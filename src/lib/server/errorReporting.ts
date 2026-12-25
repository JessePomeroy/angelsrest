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
 * Without PUBLIC_SENTRY_DSN every function is a no-op and the SDK never loads.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { subscribe } from "node:diagnostics_channel";
import type { ClientRequest, IncomingMessage } from "node:http";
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

const FLUSH_TIMEOUT_MS = 2000;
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

/** Other headers can carry credentials: cookies, Authorization, Vercel's own tokens. */
const REPORTED_HEADERS = [
	"accept",
	"accept-language",
	"content-length",
	"content-type",
	"host",
	"origin",
	"referer",
	"sec-fetch-dest",
	"sec-fetch-mode",
	"sec-fetch-site",
	"user-agent",
	"x-vercel-id",
];

const requestContext = new AsyncLocalStorage<RequestContext | undefined>();
let sdk: Promise<SentrySdk | undefined> | undefined;

// Vercel imports instrumentation before SvelteKit initializes $env/dynamic, so
// the public DSN is read from Node directly.
function isEnabled(): boolean {
	return Boolean(process.env.PUBLIC_SENTRY_DSN);
}

async function loadSdk(): Promise<SentrySdk | undefined> {
	try {
		const sentry = await import("@sentry/node");
		sentry.init({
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
		return sentry;
	} catch (error) {
		console.error("Sentry SDK failed to load", error);
		return undefined;
	}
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
export function withRequestReporting<T>(request: Request, route: string, work: () => T): T {
	if (!isEnabled()) return work();
	const outer = requestContext.getStore();
	return requestContext.run(
		{
			route,
			method: request.method,
			request: outer?.request ?? request,
			trace: outer?.trace ?? traceFor(request),
			breadcrumbs: [...(outer?.breadcrumbs ?? [])],
		},
		work,
	);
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
 * Report an error with the current request's context. Returns at once; await
 * {@link flushErrorReports} where the process may stop straight afterwards.
 */
export function reportError(error: unknown, report: ErrorReport = {}): void {
	if (!isEnabled()) return;
	const context = requestContext.getStore();
	const breadcrumbs = [...(context?.breadcrumbs ?? [])];
	const timestamp = Date.now() / 1000;
	// A thrown non-Error has no stack of its own; keep the caller's.
	const syntheticException =
		error instanceof Error ? undefined : new Error("Sentry syntheticException");
	const { mechanism, ...captureContext } = report;

	sdk ??= loadSdk();
	const delivered = sdk
		.then(async (sentry) => {
			if (!sentry) return;
			// Outside the request context, so the SDK's own upload is not a breadcrumb.
			await requestContext.run(undefined, () => {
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
				return sentry.flush(FLUSH_TIMEOUT_MS);
			});
		})
		.catch((failure) => console.error("Sentry report failed", failure));
	keepFunctionAlive(delivered);
}

function describeRequest(scope: Scope, { route, method, request }: RequestContext): void {
	scope.setTag("route", route);
	scope.setTag("method", method);
	scope.setTransactionName(`${request.method} ${new URL(request.url).pathname}`);
	const headers: Record<string, string> = {};
	for (const name of REPORTED_HEADERS) {
		const value = request.headers.get(name);
		if (value) headers[name] = value;
	}
	scope.setSDKProcessingMetadata({
		normalizedRequest: { method: request.method, url: request.url, headers },
	});
}

/**
 * Vercel freezes the instance once the response ends, and the first report
 * still has the SDK to load. This is the lookup behind `waitUntil` in
 * `@vercel/functions`; outside Vercel there is nothing to keep alive.
 */
function keepFunctionAlive(work: Promise<void>): void {
	const vercel = globalThis as {
		[key: symbol]: { get?(): { waitUntil?(work: Promise<void>): void } | undefined } | undefined;
	};
	vercel[Symbol.for("@vercel/request-context")]?.get?.()?.waitUntil?.(work);
}

/**
 * Wait until earlier reports are sent, but never longer than `timeoutMs`, which
 * includes loading the SDK for a first report. Unfinished work carries on under
 * `waitUntil`. Resolves to whether everything was sent; never rejects.
 */
export async function flushErrorReports(timeoutMs = FLUSH_TIMEOUT_MS): Promise<boolean> {
	if (!sdk) return true;
	const sent = sdk.then((sentry) => (sentry ? sentry.flush(timeoutMs) : true)).catch(() => false);
	let timer: NodeJS.Timeout | undefined;
	const timedOut = new Promise<boolean>((resolve) => {
		timer = setTimeout(resolve, timeoutMs, false);
	});
	return Promise.race([sent, timedOut]).finally(() => clearTimeout(timer));
}

/** Install the process-level handlers. Called once from `instrumentation.server.ts`. */
export function startErrorReporting(): void {
	if (!isEnabled()) return;
	process.on("uncaughtException", onUncaughtException);
	process.on("unhandledRejection", onUnhandledRejection);
	recordOutgoingRequests();
}

let reportedUncaughtException = false;

/** As the SDK does: report the first, then exit unless another listener takes over. */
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
	// No response is waiting, so let the SDK finish loading before the clock starts.
	void Promise.resolve(sdk)
		.then(() => flushErrorReports())
		.finally(() => process.exit(1));
}

/** As the SDK does: report, log, and keep the process running. */
function onUnhandledRejection(reason: unknown): void {
	if (reason instanceof Object && "name" in reason && reason.name === "AbortError") return;
	reportError(reason, {
		level: "error",
		extra: { unhandledPromiseRejection: true },
		mechanism: { type: "auto.node.onunhandledrejection", handled: false },
	});
	console.error("Unhandled promise rejection:", reason);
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
