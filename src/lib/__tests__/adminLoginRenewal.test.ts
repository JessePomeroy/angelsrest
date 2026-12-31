/** @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLoginRenewal, FIRST_WAIT_MS, LONGEST_WAIT_MS } from "../adminLoginRenewal";

const login = (token: string) => ({ data: { token }, error: null });
const failed = (status: number) => ({ data: null, error: { status } });
type Answer = Awaited<ReturnType<Parameters<typeof createLoginRenewal>[0]>>;

const request = vi.fn<() => Promise<Answer>>();
const noConnection = () => Promise.reject(new TypeError("Failed to fetch"));
let visibility: DocumentVisibilityState;
let started: Array<ReturnType<typeof createLoginRenewal>>;

function createRenewal() {
	const renewal = createLoginRenewal(request);
	started.push(renewal);
	return renewal;
}

function showTab(state: DocumentVisibilityState) {
	visibility = state;
	document.dispatchEvent(new Event("visibilitychange"));
}

/** Starts a renewal and records when each request leaves and what Convex receives. */
function renew() {
	const start = Date.now();
	const sentAt: number[] = [];
	const answer = request.getMockImplementation() ?? noConnection;
	request.mockImplementation(() => {
		sentAt.push(Date.now() - start);
		return answer();
	});
	const result = { sentAt, received: undefined as string | null | undefined };
	void createRenewal()
		.fetchAccessToken()
		.then((token) => {
			result.received = token;
		});
	return result;
}

beforeEach(() => {
	vi.useFakeTimers();
	request.mockReset();
	visibility = "visible";
	started = [];
	vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
	vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
});
afterEach(() => {
	for (const renewal of started) renewal.stop();
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("renewing the admin login", () => {
	it("asks once when the server answers", async () => {
		request.mockResolvedValue(login("first"));
		const renewal = renew();
		await vi.advanceTimersByTimeAsync(3_600_000);
		expect(renewal.received).toBe("first");
		expect(renewal.sentAt).toEqual([0]);
	});

	it.each<[string, Answer]>([
		["401", failed(401)],
		["403", failed(403)],
		["404", failed(404)],
		["a redirect", failed(302)],
		["an answer without a login", { data: { token: null }, error: null }],
		["an empty answer", { data: null, error: null }],
	])("ends the login at once after %s", async (_name, answer) => {
		request.mockResolvedValue(answer);
		const renewal = renew();
		await vi.advanceTimersByTimeAsync(0);
		expect(renewal.received).toBeNull();
		await vi.advanceTimersByTimeAsync(3_600_000);
		expect(renewal.sentAt).toEqual([0]);
	});

	it.each<[string, () => Promise<Answer>]>([
		["500", async () => failed(500)],
		["503", async () => failed(503)],
		["429", async () => failed(429)],
		["408", async () => failed(408)],
		["a lost connection", noConnection],
		["a request that timed out", () => Promise.reject(new DOMException("", "AbortError"))],
	])("asks again after %s", async (_name, answer) => {
		request.mockImplementation(answer);
		const renewal = renew();
		await vi.advanceTimersByTimeAsync(FIRST_WAIT_MS - 1);
		expect(renewal.sentAt).toEqual([0]);
		expect(renewal.received).toBeUndefined();
		request.mockResolvedValue(login("second"));
		await vi.advanceTimersByTimeAsync(1);
		expect(renewal.received).toBe("second");
	});

	it("waits longer each time, up to a limit", async () => {
		request.mockResolvedValue(failed(500));
		const { sentAt } = renew();
		await vi.advanceTimersByTimeAsync(600_000);
		const waits = sentAt.slice(1).map((at, index) => at - sentAt[index]);
		expect(waits.slice(0, 7)).toEqual([500, 1000, 2000, 4000, 8000, 16_000, LONGEST_WAIT_MS]);
		expect(new Set(waits.slice(6))).toEqual(new Set([LONGEST_WAIT_MS]));
	});

	it("ends the login when a refusal follows a failure", async () => {
		request.mockResolvedValueOnce(failed(500)).mockResolvedValue(failed(401));
		const renewal = createRenewal().fetchAccessToken();
		await vi.advanceTimersByTimeAsync(3_600_000);
		await expect(renewal).resolves.toBeNull();
		expect(request).toHaveBeenCalledTimes(2);
	});

	it("sends nothing while offline and asks as soon as the connection returns", async () => {
		vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
		request.mockImplementation(noConnection);
		const { sentAt } = renew();
		await vi.advanceTimersByTimeAsync(3_600_000);
		expect(sentAt).toEqual([0]);

		// The first request after a drop often fails too, so the waits start short again.
		vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
		window.dispatchEvent(new Event("online"));
		await vi.advanceTimersByTimeAsync(FIRST_WAIT_MS);
		expect(sentAt).toEqual([0, 3_600_000, 3_600_000 + FIRST_WAIT_MS]);
	});

	it("keeps asking a server that answers even if the browser believes it is offline", async () => {
		vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
		request.mockResolvedValue(failed(500));
		const { sentAt } = renew();
		await vi.advanceTimersByTimeAsync(FIRST_WAIT_MS);
		expect(sentAt).toEqual([0, FIRST_WAIT_MS]);
	});

	it.each([true, false])("asks when the tab is shown again, connected: %s", async (onLine) => {
		vi.spyOn(navigator, "onLine", "get").mockReturnValue(onLine);
		request.mockImplementation(noConnection);
		const { sentAt } = renew();
		await vi.advanceTimersByTimeAsync(20_000);
		const before = sentAt.length;
		showTab("hidden");
		await vi.advanceTimersByTimeAsync(0);
		expect(sentAt).toHaveLength(before);
		showTab("visible");
		await vi.advanceTimersByTimeAsync(0);
		expect(sentAt).toHaveLength(before + 1);
	});

	it("stops between two requests, and ignores an answer that arrives after stopping", async () => {
		request.mockResolvedValue(failed(500));
		const renewal = createRenewal();
		const waiting = renewal.fetchAccessToken();
		await vi.advanceTimersByTimeAsync(100);
		renewal.stop();
		await expect(waiting).resolves.toBeNull();

		const { promise, resolve } = Promise.withResolvers<Answer>();
		request.mockReturnValue(promise);
		const asking = renewal.fetchAccessToken();
		renewal.stop();
		resolve(login("late"));
		await expect(asking).resolves.toBeNull();

		window.dispatchEvent(new Event("online"));
		showTab("visible");
		await vi.advanceTimersByTimeAsync(3_600_000);
		expect(request).toHaveBeenCalledTimes(2);
	});

	it("goes on with only the newest of two calls", async () => {
		request.mockResolvedValue(failed(500));
		const renewal = createRenewal();
		const older = renewal.fetchAccessToken();
		await vi.advanceTimersByTimeAsync(100);
		const newer = renewal.fetchAccessToken();
		await expect(older).resolves.toBeNull();
		request.mockResolvedValue(login("new"));
		await vi.advanceTimersByTimeAsync(FIRST_WAIT_MS);
		await expect(newer).resolves.toBe("new");
		expect(request).toHaveBeenCalledTimes(3);
	});
});
