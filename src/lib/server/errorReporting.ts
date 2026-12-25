/**
 * Server error reporting that loads the Sentry SDK on the first error.
 *
 * `@sentry/node` is about 590 modules. Loading it at startup cost every cold
 * function several times more CPU than the application itself, and this site
 * uses it for error capture only. So nothing here imports it statically: this
 * module keeps the request context, breadcrumbs and process-level handlers, and
 * the first report loads the SDK, which then only builds and sends events.
 * Server code must report through this module; a static `@sentry/node` import
 * anywhere in the server graph brings the startup cost back.
 *
 * An error must never go missing quietly. Vercel's `waitUntil` keeps the
 * function running until a report is sent, so visitors do not wait for it.
 * Where that is unavailable the response waits instead, for a bounded time. A
 * report that still fails is written to the log.
 *
 * Without PUBLIC_SENTRY_DSN every function is a no-op and the SDK never loads.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { subscribe } from "node:diagnostics_channel";
import type { ClientRequest, IncomingMessage } from "node:http";
import { format } from "node:util";
import type { Breadcrumb, Scope, SeverityLevel } from "@sentry/node";
import { scrubPrivateCapabilityTelemetry } from "$lib/capabilityPrivacy";

type SentrySdk = typeof import("@sentry/node");

interface RequestContext {
	route: string;
	method: string;
	/** The incoming request. Internal SvelteKit fetches keep the outer one. */
	request: Request;
	/** Trace shared by every event of this request. */
	trace: { traceId: string; parentSpanId?: string; sampleRand: number };
	breadcrumbs: Breadcrumb[];
}

export interface ErrorReport {
	level?: SeverityLevel;
	tags?: Record<string, string>;
	extra?: Record<string, unknown>;
	contexts?: Record<string, Record<string, unknown>>;
	mechanism?: { type: string; handled: boolean };
}

/**
 * Longest that a response, a job or a crashing process waits for its reports.
 * The clock starts when the SDK is ready: loading it is a single blocking step
 * of about half a second, so a timer over both could not cut a slow load short,
 * only give up right after it with the report unsent.
 */
const WAIT_LIMIT_MS = 2000;
/** Longest that they wait for the SDK before that. */
const LOAD_LIMIT_MS = 3000;
/** Longest that one report may take to send while `waitUntil` keeps the function running. */
const SEND_LIMIT_MS = 10_000;
/** Time for the last open response to leave before the SDK load blocks it. */
const RESPONSE_HEAD_START_MS = 50;
/** Longest that open requests can put off loading the SDK for a first report. */
const LOAD_DELAY_LIMIT_MS = 1000;
const MAX_BREADCRUMBS = 100;

/**
 * SDK defaults this module replaces: they must run before the first error to be
 * useful, or they write to SDK scopes that concurrent requests would share.
 */
const REPLACED_INTEGRATIONS = new Set([
	"OnUncaughtException",
	"OnUnhandledRejection",
	"Http",
	"NodeFetch",
	"Console",
	"ChildProcess",
	"ProcessSession",
]);

/** Any other header can carry credentials: cookies, Authorization, Vercel's own tokens. */
const REPORTED_HEADERS = [
	"accept",
	"accept-encoding",
	"accept-language",
	"baggage",
	"connection",
	"content-length",
	"content-type",
	"host",
	"origin",
	"referer",
	"sec-ch-ua",
	"sec-ch-ua-mobile",
	"sec-ch-ua-platform",
	"sec-fetch-dest",
	"sec-fetch-mode",
	"sec-fetch-site",
	"sec-fetch-user",
	"sec-purpose",
	"sentry-trace",
	"user-agent",
	"x-forwarded-host",
	"x-forwarded-proto",
	"x-sveltekit-action",
	"x-vercel-deployment-url",
	"x-vercel-id",
	"x-vercel-ip-country",
];

const requestContext = new AsyncLocalStorage<RequestContext | undefined>();
/** For `handleError`, which runs outside the request's async context when a hook throws. */
const contextByRequest = new WeakMap<Request, RequestContext>();

/** Reports not sent yet, and those among them that nothing keeps the function running for. */
const pending = new Set<Promise<void>>();
const unattended = new Set<Promise<void>>();

let openRequests = 0;
let sdk: Promise<SentrySdk> | undefined;
const sdkDue = Promise.withResolvers<void>();

// Vercel imports instrumentation before SvelteKit initializes $env/dynamic, so
// the public DSN is read from Node directly.
function isEnabled(): boolean {
	return Boolean(process.env.PUBLIC_SENTRY_DSN);
}

function loadSdk(): Promise<SentrySdk> {
	sdkDue.resolve();
	sdk ??= importSdk();
	return sdk;
}

/**
 * Loading the SDK blocks every request of this instance for about half a
 * second, so a first report waits for a moment without open requests.
 */
function loadSdkWhenIdle(): void {
	if (sdk || openRequests > 0) return;
	setTimeout(() => {
		if (openRequests === 0) sdkDue.resolve();
	}, RESPONSE_HEAD_START_MS).unref();
}

async function importSdk(): Promise<SentrySdk> {
	const sentry = await import("@sentry/node");
	const client = sentry.init({
		dsn: process.env.PUBLIC_SENTRY_DSN,
		// Tag every event with which site it came from. Lets a single Sentry
		// project serve multiple deployments (angelsrest, reflecting-pool,
		// future per-client deploys) with filterable issue lists.
		initialScope: {
			tags: { site: "angelsrest" },
		},
		// Error capture only for now. Performance, replays, profiling all off
		// to keep us comfortably under the 5K events/month free-tier ceiling.
		tracesSampleRate: 0,
		defaultIntegrations: sentry
			.getDefaultIntegrationsWithoutPerformance()
			.filter(({ name }) => !REPLACED_INTEGRATIONS.has(name)),
		// Loader hooks only serve tracing, and the application is loaded by now.
		registerEsmLoaderHooks: false,
		// Don't capture PII by default — order webhooks contain customer
		// emails and addresses. We'll attach scrubbed context manually via
		// the structured logger when needed.
		sendDefaultPii: false,
		// Bearer capabilities live in URL paths and queries. Scrub freshly captured request
		// data and breadcrumbs retained before a later, unrelated error is emitted.
		beforeBreadcrumb: scrubPrivateCapabilityTelemetry,
		beforeSend: scrubPrivateCapabilityTelemetry,
		beforeSendTransaction: scrubPrivateCapabilityTelemetry,
	});
	if (!client?.getTransport()) throw new Error("PUBLIC_SENTRY_DSN is not a usable DSN");
	// The SDK itself only mentions a refused or failed upload in debug builds.
	client.on("afterSendEvent", (event, { statusCode = 0 }) => {
		if (statusCode >= 200 && statusCode < 300) return;
		const errors = event.exception?.values?.map(({ type, value }) => `${type}: ${value}`);
		console.error("Sentry did not accept an error report:", statusCode || "no response", errors);
	});
	return sentry;
}

/** Continue the trace of a browser that sent one, so its events link to ours. */
function traceFor(request: Request): RequestContext["trace"] {
	const [, traceId = randomBytes(16).toString("hex"), parentSpanId] =
		request.headers.get("sentry-trace")?.match(/^([0-9a-f]{32})-([0-9a-f]{16})/) ?? [];
	return { traceId, parentSpanId, sampleRand: Math.random() };
}

/**
 * Run a request with the context its error reports need. Concurrent requests
 * share one instance on Vercel, so the context follows the async call chain.
 */
export async function withRequestReporting<T>(
	request: Request,
	route: string,
	work: () => T | Promise<T>,
): Promise<T> {
	if (!isEnabled()) return work();
	const outer = requestContext.getStore();
	const context: RequestContext = {
		route,
		method: request.method,
		request: outer?.request ?? request,
		trace: outer?.trace ?? traceFor(request),
		breadcrumbs: [...(outer?.breadcrumbs ?? [])],
	};
	contextByRequest.set(request, context);
	if (outer) return requestContext.run(context, work);
	openRequests += 1;
	try {
		return await requestContext.run(context, work);
	} finally {
		await finishErrorReports();
		openRequests -= 1;
		if (pending.size > 0) loadSdkWhenIdle();
	}
}

function pushBreadcrumb(context: RequestContext | undefined, breadcrumb: Breadcrumb): void {
	if (!context) return;
	context.breadcrumbs.push({ timestamp: Date.now() / 1000, ...breadcrumb });
	if (context.breadcrumbs.length > MAX_BREADCRUMBS) context.breadcrumbs.shift();
}

/** Remember a step of the current request for a later error in the same request. */
export function addReportBreadcrumb(breadcrumb: Breadcrumb): void {
	pushBreadcrumb(requestContext.getStore(), breadcrumb);
}

/**
 * Report an error with the current request's context, or that of `request`.
 * Returns at once. End a request with {@link finishErrorReports}, and use
 * {@link flushErrorReports} where the report has to be out before going on.
 */
export function reportError(error: unknown, report: ErrorReport = {}, request?: Request): void {
	if (!isEnabled()) return;
	const context = (request && contextByRequest.get(request)) ?? requestContext.getStore();
	const breadcrumbs = [...(context?.breadcrumbs ?? [])];
	const timestamp = Date.now() / 1000;
	// A thrown non-Error has no stack of its own; keep the caller's.
	const syntheticException =
		error instanceof Error ? undefined : new Error("Sentry syntheticException");
	const { mechanism, ...captureContext } = report;

	if (!sdk) setTimeout(sdkDue.resolve, LOAD_DELAY_LIMIT_MS).unref();
	loadSdkWhenIdle();
	const sent = sdkDue.promise
		.then(loadSdk)
		.then((sentry) =>
			// Outside the request context, so the SDK's own upload is not a breadcrumb.
			requestContext.run(undefined, async () => {
				sentry.withIsolationScope((scope) => {
					scope.addEventProcessor((event) => ({ ...event, timestamp }));
					if (context) {
						describeRequest(scope, context);
						sentry.getCurrentScope().setPropagationContext(context.trace);
					}
					for (const breadcrumb of breadcrumbs) sentry.addBreadcrumb(breadcrumb);
					sentry.captureException(error, {
						captureContext,
						...(mechanism ? { mechanism } : {}),
						...(syntheticException ? { syntheticException } : {}),
					});
				});
				if (!(await sentry.flush(SEND_LIMIT_MS))) throw new Error("Sentry did not answer in time");
			}),
		)
		.catch((reason) => console.error("Could not report an error to Sentry:", error, reason))
		.finally(() => {
			pending.delete(sent);
			unattended.delete(sent);
		});
	pending.add(sent);
	if (!keepFunctionRunning(sent)) unattended.add(sent);
}

function describeRequest(scope: Scope, { route, method, request }: RequestContext): void {
	scope.setTag("route", route);
	scope.setTag("method", method);
	const { pathname, search } = new URL(request.url);
	scope.setTransactionName(`${request.method} ${pathname}`);
	const headers: Record<string, string> = {};
	for (const name of REPORTED_HEADERS) {
		const value = request.headers.get(name);
		if (value) headers[name] = value;
	}
	scope.setSDKProcessingMetadata({
		normalizedRequest: {
			method: request.method,
			url: request.url,
			headers,
			// The scrubber finds secrets by the "?" or "&" in front of their name.
			...(search ? { query_string: search } : {}),
		},
	});
}

/**
 * Ask Vercel not to freeze the function until `work` settles. False if nothing
 * accepted it.
 *
 * This is the lookup that `waitUntil` in `@vercel/functions` 4 makes. The
 * package is not used because importing it adds half again to the startup CPU
 * (74 modules), and it does not say whether there was a context to accept the
 * work.
 */
function keepFunctionRunning(work: Promise<unknown>): boolean {
	const vercel = globalThis as {
		[key: symbol]: { get?(): { waitUntil?(work: Promise<unknown>): void } | undefined } | undefined;
	};
	try {
		const context = vercel[Symbol.for("@vercel/request-context")]?.get?.();
		if (!context?.waitUntil) return false;
		context.waitUntil(work);
		return true;
	} catch {
		return false;
	}
}

/**
 * Make sure that reports outlive the response being finished. Only waits, as
 * long as {@link flushErrorReports}, when Vercel cannot keep the function running.
 */
export async function finishErrorReports(): Promise<void> {
	if (unattended.size === 0) return;
	const reports = Promise.all(unattended);
	unattended.clear();
	if (!keepFunctionRunning(reports)) await flushErrorReports();
}

/**
 * Wait until every report so far is sent or has failed, but no longer than
 * `timeoutMs` once the SDK is loaded. Never rejects.
 */
export async function flushErrorReports(timeoutMs = WAIT_LIMIT_MS): Promise<void> {
	if (pending.size === 0) return;
	// A failed load is logged by the reports that needed it.
	const loaded = loadSdk().catch(() => {});
	if (!(await settlesWithin(LOAD_LIMIT_MS, loaded))) {
		console.error(`The Sentry SDK did not load; ${pending.size} error report(s) not sent`);
	} else if (!(await settlesWithin(timeoutMs, Promise.all(pending)))) {
		console.error(`${pending.size} error report(s) not sent to Sentry after ${timeoutMs} ms`);
	}
}

async function settlesWithin(timeoutMs: number, work: Promise<unknown>): Promise<boolean> {
	const { promise: timedOut, resolve: giveUp } = Promise.withResolvers<false>();
	const timer = setTimeout(giveUp, timeoutMs, false);
	const settled = await Promise.race([work.then(() => true), timedOut]);
	clearTimeout(timer);
	return settled;
}

/** Install the process-level handlers. Called once from `instrumentation.server.ts`. */
export function startErrorReporting(): void {
	if (!isEnabled()) return;
	process.on("uncaughtException", onUncaughtException);
	process.on("unhandledRejection", onUnhandledRejection);
	recordConsoleCalls();
	recordOutgoingRequests();
}

let reportedUncaughtException = false;

/**
 * As the SDK does: report the first, then log it and exit with code 1, unless
 * another listener takes over. The exit waits for the report as long as the SDK
 * would, at most {@link WAIT_LIMIT_MS}, plus the time to load it.
 */
function onUncaughtException(error: unknown): void {
	if (!reportedUncaughtException) {
		reportedUncaughtException = true;
		reportError(error, {
			level: "fatal",
			mechanism: { type: "auto.node.onuncaughtexception", handled: false },
		});
	}
	if (process.listeners("uncaughtException").some((listener) => listener !== onUncaughtException)) {
		return;
	}
	console.error(error);
	void flushErrorReports().finally(() => process.exit(1));
}

/** As the SDK does, including its log lines: report, log, and keep the process running. */
function onUnhandledRejection(reason: unknown): void {
	if (reason instanceof Object && "name" in reason && reason.name === "AbortError") return;
	reportError(reason, {
		level: "error",
		extra: { unhandledPromiseRejection: true },
		mechanism: { type: "auto.node.onunhandledrejection", handled: false },
	});
	console.warn(
		"This error originated either by throwing inside of an async function without a catch block, or by rejecting a promise which was not handled with .catch(). The promise rejected with the reason:",
	);
	console.error(reason instanceof Object && "stack" in reason ? reason.stack : reason);
}

function recordConsoleCalls(): void {
	const levels = {
		debug: "debug",
		info: "info",
		log: "log",
		warn: "warning",
		error: "error",
	} as const;
	for (const method of ["debug", "info", "log", "warn", "error"] as const) {
		const original = console[method];
		console[method] = (...args: unknown[]) => {
			if (requestContext.getStore()) {
				addReportBreadcrumb({
					category: "console",
					level: levels[method],
					message: format(...args),
					data: { arguments: args, logger: "console" },
				});
			}
			original.apply(console, args);
		};
	}
}

/**
 * Breadcrumbs for outgoing `fetch` and `node:http` calls (the Stripe SDK uses
 * the latter). Responses arrive in the async context of the connection, which
 * requests reuse, so each call is matched to its owner when it starts.
 */
function recordOutgoingRequests(): void {
	const owners = new WeakMap<object, RequestContext>();
	const claim = (message: unknown) => {
		const context = requestContext.getStore();
		if (context) owners.set((message as { request: object }).request, context);
	};
	const record = (request: object, method: string, url: string, statusCode = 0) =>
		pushBreadcrumb(owners.get(request), {
			category: "http",
			type: "http",
			...(statusCode >= 400 ? { level: statusCode >= 500 ? "error" : "warning" } : {}),
			// Query strings can carry capabilities and say little about a failure.
			data: { "http.method": method, url: url.split("?")[0], status_code: statusCode },
		});

	subscribe("undici:request:create", claim);
	subscribe("undici:request:headers", (message) => {
		const { request, response } = message as {
			request: { origin: string; path: string; method: string };
			response: { statusCode: number };
		};
		record(request, request.method, `${request.origin}${request.path}`, response.statusCode);
	});
	subscribe("http.client.request.created", claim);
	subscribe("http.client.response.finish", (message) => {
		const { request, response } = message as { request: ClientRequest; response: IncomingMessage };
		const url = `${request.protocol}//${request.host}${request.path}`;
		record(request, request.method, url, response.statusCode);
	});
}
