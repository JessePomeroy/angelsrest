import { readdirSync, readFileSync } from "node:fs";
import { createServer, get as httpGet, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

interface SentEvent {
	timestamp: number;
	level: string;
	transaction?: string;
	tags: Record<string, string>;
	extra?: Record<string, unknown>;
	contexts: Record<string, Record<string, unknown>>;
	request?: {
		url: string;
		method: string;
		query_string?: string;
		headers: Record<string, string>;
	};
	breadcrumbs?: { category: string; message?: string; data?: Record<string, unknown> }[];
	exception: { values: { type: string; value: string; mechanism: Record<string, unknown> }[] };
}

let ingest: Server;
/** How the ingest server answers; 0 leaves the request hanging. */
let answer: number;
let received: string[];
/** What the module writes with `console.error`, which it wraps itself. */
const logged = vi.fn();

/** Events the local ingest server has received, in order of arrival. */
function events(): SentEvent[] {
	return received.flatMap((envelope) => {
		const [, header, body] = envelope.split("\n");
		return JSON.parse(header ?? "{}").type === "event" ? [JSON.parse(body ?? "")] : [];
	});
}

function eventFor(value: string): SentEvent {
	const found = events().filter((event) => event.exception.values.at(-1)?.value === value);
	expect(found).toHaveLength(1);
	return found[0] as SentEvent;
}

/** A fresh copy of the module, as after a cold start. */
async function coldStart() {
	vi.resetModules();
	return import("../errorReporting");
}

function get(url: string, headers: Record<string, string> = {}) {
	return new Request(`https://angelsrest.online${url}`, { headers });
}

// Most tests use the real SDK. Its first import is slow enough on a busy
// machine to outlast a test, so pay for it once here.
beforeAll(async () => {
	await import("@sentry/node");
}, 60_000);

beforeEach(async () => {
	answer = 200;
	received = [];
	ingest = createServer((request, response) => {
		const chunks: Buffer[] = [];
		request.on("data", (chunk) => chunks.push(chunk));
		request.on("end", () => {
			if (!answer) return;
			const body = Buffer.concat(chunks);
			received.push(
				(request.headers["content-encoding"] === "gzip" ? gunzipSync(body) : body).toString(),
			);
			response.statusCode = answer;
			response.end("{}");
		});
	});
	await new Promise<void>((resolve) => ingest.listen(0, "127.0.0.1", resolve));
	const { port } = ingest.address() as AddressInfo;
	vi.stubEnv("PUBLIC_SENTRY_DSN", `http://0123456789abcdef0123456789abcdef@127.0.0.1:${port}/1`);
	logged.mockReset();
	vi.stubGlobal("console", { ...console, log: vi.fn(), warn: vi.fn(), error: logged });
});

afterEach(() => {
	vi.doUnmock("@sentry/node");
	vi.useRealTimers();
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	ingest.closeAllConnections();
	ingest.close();
});

describe("lazy Sentry loading", () => {
	it("keeps the Sentry SDK out of the static server graph", { timeout: 30_000 }, () => {
		const root = path.resolve("src");
		const importing = readdirSync(root, { recursive: true, encoding: "utf8" })
			.filter((file) => /\.(ts|svelte)$/.test(file) && !/\.test\.ts$/.test(file))
			.filter((file) => {
				const source = readFileSync(path.join(root, file), "utf8");
				return source.includes("@sentry/") && /^import (?!type\b)[^;]*?["']@sentry\//m.test(source);
			});
		expect(importing).toEqual(["hooks.client.ts"]);
	});

	it("loads the SDK once, on the first report", async () => {
		const loaded = vi.fn();
		const sentry = {
			init: vi.fn(() => ({ getTransport: () => ({}), on: vi.fn() })),
			getDefaultIntegrationsWithoutPerformance: () => [],
			withIsolationScope: (work: (scope: unknown) => void) => work({ addEventProcessor: vi.fn() }),
			captureException: vi.fn(),
			flush: vi.fn(async () => true),
		};
		vi.doMock("@sentry/node", () => {
			loaded();
			return sentry;
		});
		const { flushErrorReports, reportError, withRequestReporting } = await coldStart();
		await withRequestReporting(get("/about"), "/about", async () => "page");
		await flushErrorReports();
		expect(loaded).not.toHaveBeenCalled();

		reportError(new Error("first"));
		reportError(new Error("second"));
		await flushErrorReports();
		expect(loaded).toHaveBeenCalledOnce();
		expect(sentry.init).toHaveBeenCalledOnce();
		expect(sentry.captureException).toHaveBeenCalledTimes(2);
	});

	it("does nothing without a DSN", async () => {
		vi.stubEnv("PUBLIC_SENTRY_DSN", "");
		const loaded = vi.fn(() => ({}));
		vi.doMock("@sentry/node", loaded);
		const on = vi.spyOn(process, "on");
		const reporting = await coldStart();
		reporting.startErrorReporting();
		const result = await reporting.withRequestReporting(get("/about"), "/about", () => {
			reporting.addReportBreadcrumb({ message: "step" });
			reporting.reportError(new Error("ignored"));
			return "page";
		});
		expect(result).toBe("page");
		await reporting.flushErrorReports();
		expect(on).not.toHaveBeenCalled();
		expect(loaded).not.toHaveBeenCalled();
	});

	it("logs the original error when the SDK cannot load", async () => {
		vi.doMock("@sentry/node", () => {
			throw new Error("missing module");
		});
		const { flushErrorReports, reportError } = await coldStart();
		const first = new Error("lost");
		const second = new Error("lost too");
		reportError(first);
		reportError(second);
		await flushErrorReports();
		for (const error of [first, second]) {
			expect(logged).toHaveBeenCalledWith(
				"Could not report an error to Sentry:",
				error,
				expect.any(Error),
			);
		}
	});

	it("logs the original error when the DSN is unusable", async () => {
		vi.stubEnv("PUBLIC_SENTRY_DSN", "not a dsn");
		const { flushErrorReports, reportError } = await coldStart();
		const error = new Error("nowhere to go");
		reportError(error);
		await flushErrorReports();
		expect(logged).toHaveBeenCalledWith(
			"Could not report an error to Sentry:",
			error,
			expect.any(Error),
		);
	});
});

describe("delivered events", () => {
	it("describes the request, scrubs capabilities and leaves credentials out", async () => {
		const { addReportBreadcrumb, flushErrorReports, reportError, withRequestReporting } =
			await coldStart();
		const request = get("/delivery/SECRET1?token=SECRET2", {
			"user-agent": "test-agent",
			referer: "https://angelsrest.online/portal/SECRET3",
			cookie: "session=SECRET4",
			authorization: "Bearer SECRET5",
			"x-vercel-sc-headers": '{"Authorization":"Bearer SECRET6"}',
			"sentry-trace": "0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-0",
		});
		const before = Date.now() / 1000;
		await withRequestReporting(request, "/delivery/[token]", () => {
			addReportBreadcrumb({ category: "webhook", message: "opened /delivery/SECRET7" });
			reportError(new Error("load failed"), {
				tags: { stage: "webhook" },
				extra: { durationMs: 12 },
				contexts: { meta: { itemCount: 3 } },
				mechanism: { type: "auto.function.sveltekit.handle_error", handled: false },
			});
			addReportBreadcrumb({ message: "after the error" });
		});
		const reportedBy = Date.now() / 1000;
		await flushErrorReports();

		const event = eventFor("load failed");
		expect(event).toMatchObject({
			level: "error",
			transaction: "GET /delivery/[redacted]",
			tags: {
				site: "angelsrest",
				route: "/delivery/[redacted]",
				method: "GET",
				stage: "webhook",
			},
			extra: { durationMs: 12 },
			contexts: {
				meta: { itemCount: 3 },
				trace: {
					trace_id: "0af7651916cd43dd8448eb211c80319c",
					parent_span_id: "b7ad6b7169203331",
				},
			},
			request: {
				method: "GET",
				url: "https://angelsrest.online/delivery/[redacted]?token=[redacted]",
				query_string: "?token=[redacted]",
				headers: {
					"user-agent": "test-agent",
					referer: "https://angelsrest.online/portal/[redacted]",
				},
			},
		});
		expect(event.exception.values[0]?.mechanism).toMatchObject({
			type: "auto.function.sveltekit.handle_error",
			handled: false,
		});
		expect(event.breadcrumbs?.map(({ message }) => message)).toEqual([
			"opened /delivery/[redacted]",
		]);
		// The time of the error, not of the SDK becoming ready.
		expect(event.timestamp).toBeGreaterThanOrEqual(before);
		expect(event.timestamp).toBeLessThanOrEqual(reportedBy);
		// Stack frames quote this file's source, so look at everything else.
		expect(JSON.stringify({ ...event, exception: undefined })).not.toMatch(/SECRET\d/);
	});

	it("keeps concurrent requests apart before and after the SDK is ready", async () => {
		const { addReportBreadcrumb, flushErrorReports, reportError, withRequestReporting } =
			await coldStart();
		const fail = (name: string, delayMs: number) =>
			withRequestReporting(get(`/${name}`), `/${name}`, async () => {
				addReportBreadcrumb({ message: `${name} started` });
				await new Promise((resolve) => setTimeout(resolve, delayMs));
				reportError(new Error(name));
				await flushErrorReports();
			});
		await Promise.all([fail("shop", 10), fail("blog", 5), fail("about", 0)]);
		await Promise.all([fail("cart", 5), fail("gallery", 0)]);

		for (const name of ["shop", "blog", "about", "cart", "gallery"]) {
			const event = eventFor(name);
			expect(event.tags.route).toBe(`/${name}`);
			expect(event.request?.url).toBe(`https://angelsrest.online/${name}`);
			expect(event.breadcrumbs?.map(({ message }) => message)).toEqual([`${name} started`]);
		}
		const traces = events().map(({ contexts }) => contexts.trace);
		expect(new Set(traces.map((trace) => trace?.trace_id)).size).toBe(5);
		expect(traces.every((trace) => trace?.parent_span_id === undefined)).toBe(true);
	});

	it("reports an error once when it is logged and then rethrown", async () => {
		const { flushErrorReports, reportError } = await coldStart();
		const error = new Error("rethrown");
		reportError(error, { tags: { stage: "webhook" } });
		reportError(error);
		await flushErrorReports();
		expect(eventFor("rethrown").tags.stage).toBe("webhook");
	});

	it("records outgoing calls for the request that made them, even on a reused connection", async () => {
		const upstream = createServer((request, response) => {
			response.statusCode = request.url?.startsWith("/fail") ? 500 : 200;
			response.end("{}");
		});
		await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
		const origin = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
		vi.spyOn(process, "on").mockReturnValue(process);
		const reporting = await coldStart();
		reporting.startErrorReporting();
		const viaFetch = async (url: string): Promise<void> => {
			await (await fetch(url)).text();
		};
		const viaHttp = (url: string) =>
			new Promise<void>((resolve) => {
				httpGet(url, (response) => response.resume().on("end", resolve));
			});
		const call = (route: string, url: string, send = viaFetch) =>
			reporting.withRequestReporting(get(route), route, async () => {
				await send(url);
				reporting.reportError(new Error(route));
				await reporting.flushErrorReports();
			});
		await call("/first", `${origin}/ok`);
		await call("/second", `${origin}/fail?key=SECRET`);
		await call("/third", `${origin}/ok`, viaHttp);
		upstream.closeAllConnections();
		upstream.close();

		expect(eventFor("/first").breadcrumbs?.map(({ data }) => data)).toEqual([
			{ "http.method": "GET", url: `${origin}/ok`, status_code: 200 },
		]);
		expect(eventFor("/second").breadcrumbs).toEqual([
			expect.objectContaining({
				category: "http",
				level: "error",
				data: { "http.method": "GET", url: `${origin}/fail`, status_code: 500 },
			}),
		]);
		expect(eventFor("/third").breadcrumbs?.map(({ data }) => data)).toEqual([
			{ "http.method": "GET", url: "http://127.0.0.1/ok", status_code: 200 },
		]);
	});

	it("logs an error that Sentry refuses", async () => {
		answer = 429;
		const { flushErrorReports, reportError } = await coldStart();
		reportError(new Error("over quota"));
		await flushErrorReports();
		await vi.waitFor(() =>
			expect(logged).toHaveBeenCalledWith("Sentry did not accept an error report:", 429, [
				"Error: over quota",
			]),
		);
	});
});

describe("the response and its reports", () => {
	/** What Vercel's runtime provides: `@vercel/node` 44 defines this exact shape. */
	function vercelRequestContext() {
		const waitUntil = vi.fn((_: Promise<unknown>) => {});
		Object.defineProperty(globalThis, Symbol.for("@vercel/request-context"), {
			configurable: true,
			value: { get: () => ({ waitUntil }) },
		});
		return waitUntil;
	}

	afterEach(() => {
		Reflect.deleteProperty(globalThis, Symbol.for("@vercel/request-context"));
	});

	it("does not load the SDK, or wait for it, while a visitor waits for a response", async () => {
		const waitUntil = vercelRequestContext();
		const loading = vi.fn(() => new Promise(() => {}));
		vi.doMock("@sentry/node", loading);
		const { finishErrorReports, reportError, withRequestReporting } = await coldStart();
		const neighbour = withRequestReporting(get("/about"), "/about", async () => {
			await new Promise((resolve) => setTimeout(resolve, 200));
			expect(loading).not.toHaveBeenCalled();
			return "page";
		});
		const failing = withRequestReporting(get("/shop"), "/shop", async () => {
			reportError(new Error("load failed"));
			await finishErrorReports();
			return "error page";
		});
		await expect(failing).resolves.toBe("error page");
		expect(waitUntil).toHaveBeenCalledOnce();
		await expect(neighbour).resolves.toBe("page");
		expect(loading).not.toHaveBeenCalled();
		await vi.waitFor(() => expect(loading).toHaveBeenCalledOnce());
	});

	it("does not let a long request hold a report back", async () => {
		vercelRequestContext();
		const { reportError, withRequestReporting } = await coldStart();
		await withRequestReporting(get("/shop"), "/shop", async () => {
			reportError(new Error("early"));
			await vi.waitFor(() => eventFor("early"), { timeout: 4_000 });
		});
	});

	it("keeps the function running until the report is sent", async () => {
		const waitUntil = vercelRequestContext();
		const { reportError, withRequestReporting } = await coldStart();
		await withRequestReporting(get("/shop"), "/shop", () => reportError(new Error("kept")));
		expect(events()).toHaveLength(0);
		await waitUntil.mock.calls[0]?.[0];
		expect(eventFor("kept").tags.route).toBe("/shop");
	});

	it("sends the report before the response when nothing keeps the function running", async () => {
		const { reportError, withRequestReporting } = await coldStart();
		await withRequestReporting(get("/shop"), "/shop", () => reportError(new Error("sent first")));
		expect(eventFor("sent first").tags.route).toBe("/shop");
	});

	it("holds the response for two seconds at most when Sentry never answers", async () => {
		answer = 0;
		const { reportError, withRequestReporting } = await coldStart();
		const started = performance.now();
		await withRequestReporting(get("/shop"), "/shop", () => reportError(new Error("unheard")));
		expect(performance.now() - started).toBeGreaterThan(1900);
		expect(logged).toHaveBeenCalledWith("1 error report(s) not sent to Sentry after 2000 ms");
	}, 4_000);

	it("does not wait for an SDK that never loads", async () => {
		vi.doMock("@sentry/node", () => new Promise(() => {}));
		const { reportError, withRequestReporting } = await coldStart();
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const answered = vi.fn();
		void withRequestReporting(get("/shop"), "/shop", () => reportError(new Error("unheard"))).then(
			answered,
		);
		await vi.advanceTimersByTimeAsync(2_900);
		expect(answered).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(200);
		expect(answered).toHaveBeenCalled();
		expect(logged).toHaveBeenCalledWith("The Sentry SDK did not load; 1 error report(s) not sent");
	});

	it("carries a background error with the next request to finish", async () => {
		const { reportError, withRequestReporting } = await coldStart();
		reportError(new Error("from a timer"));
		const waitUntil = vercelRequestContext();
		await withRequestReporting(get("/shop"), "/shop", () => {});
		await waitUntil.mock.calls[0]?.[0];
		expect(eventFor("from a timer").tags).toEqual({ site: "angelsrest" });
	});

	it("knows the request when a hook throws outside its async context", async () => {
		const { finishErrorReports, reportError, withRequestReporting, addReportBreadcrumb } =
			await coldStart();
		const request = get("/shop");
		await expect(
			withRequestReporting(request, "/shop", () => {
				addReportBreadcrumb({ message: "hook started" });
				throw new Error("hook failed");
			}),
		).rejects.toThrow("hook failed");
		reportError(new Error("hook failed"), {}, request);
		await finishErrorReports();
		const event = eventFor("hook failed");
		expect(event.tags.route).toBe("/shop");
		expect(event.breadcrumbs?.map(({ message }) => message)).toEqual(["hook started"]);
	});
});

describe("process-level handlers", () => {
	async function installedHandlers() {
		const handlers = new Map<string | symbol, (error: unknown) => void>();
		vi.spyOn(process, "on").mockImplementation((name, handler) => {
			handlers.set(name, handler);
			return process;
		});
		const reporting = await coldStart();
		reporting.startErrorReporting();
		vi.mocked(process.on).mockRestore();
		return { ...reporting, handle: (name: string, error: unknown) => handlers.get(name)?.(error) };
	}

	it("reports an unhandled rejection without exiting", async () => {
		const exit = vi.spyOn(process, "exit").mockReturnValue(undefined as never);
		const { flushErrorReports, handle, withRequestReporting } = await installedHandlers();
		await withRequestReporting(get("/shop"), "/shop", () => {
			console.log("adding %s", "a print");
			handle("unhandledRejection", new Error("nobody caught this"));
		});
		handle("unhandledRejection", new DOMException("client went away", "AbortError"));
		await flushErrorReports();
		expect(events()).toHaveLength(1);
		expect(eventFor("nobody caught this")).toMatchObject({
			level: "error",
			tags: { route: "/shop" },
			extra: { unhandledPromiseRejection: true },
			breadcrumbs: [{ category: "console", level: "log", message: "adding a print" }],
		});
		expect(exit).not.toHaveBeenCalled();
	});

	it("reports an uncaught exception before exiting, unless another listener takes over", async () => {
		const exit = vi.spyOn(process, "exit").mockReturnValue(undefined as never);
		const listeners = vi.spyOn(process, "listeners").mockReturnValue([() => {}]);
		const { flushErrorReports, handle } = await installedHandlers();
		handle("uncaughtException", new Error("fatal"));
		await flushErrorReports();
		expect(eventFor("fatal")).toMatchObject({ level: "fatal" });
		expect(exit).not.toHaveBeenCalled();

		listeners.mockReturnValue([]);
		handle("uncaughtException", new Error("again"));
		await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1));
	});

	it("exits within two seconds when Sentry never answers", async () => {
		answer = 0;
		const exit = vi.spyOn(process, "exit").mockReturnValue(undefined as never);
		vi.spyOn(process, "listeners").mockReturnValue([]);
		const { handle } = await installedHandlers();
		const error = new Error("fatal");
		handle("uncaughtException", error);
		expect(logged).toHaveBeenCalledWith(error);
		expect(exit).not.toHaveBeenCalled();
		await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1), { timeout: 2_500 });
	});
});
