/** @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "$convex/api";

const boundary = vi.hoisted(() => ({ retrieve: vi.fn(), order: vi.fn() }));
vi.mock("$app/forms", () => ({ deserialize: JSON.parse }));
vi.mock("$lib/server/stripeClient", () => ({
	getStripe: () => ({ checkout: { sessions: { retrieve: boundary.retrieve } } }),
}));
vi.mock("$lib/server/convexClient", () => ({ getConvex: () => ({ query: boundary.order }) }));

import { actions } from "../+page.server";
import { watchForOrder } from "../orderUpdates";

const sessionId = "cs_test_late";
const digital = { fulfillment: "digital", downloadItems: [0] };

describe("late order action", () => {
	const answer = (cookie?: string) =>
		actions.fulfillment({
			request: new Request("https://angelsrest.test/checkout/success?/fulfillment", {
				method: "POST",
				body: new URLSearchParams({ session_id: sessionId }),
			}),
			cookies: { get: () => cookie },
		} as never);

	beforeEach(() => {
		vi.clearAllMocks();
		vi.spyOn(console, "error").mockImplementation(() => {});
	});
	afterEach(() => vi.restoreAllMocks());

	it.each([undefined, "cs_test_other"])("tells a browser holding %s nothing", async (cookie) => {
		expect(await answer(cookie)).toEqual({ status: 403, data: undefined });
		expect(boundary.order).not.toHaveBeenCalled();
	});

	it("answers the buyer with the kind and download positions only, without Stripe", async () => {
		boundary.order.mockResolvedValueOnce(null);
		expect(await answer(sessionId)).toBeNull();

		boundary.order.mockResolvedValueOnce({
			refunded: false,
			checkoutSnapshot: {
				catalogProvider: "convex",
				items: [
					{ productKind: "print", productKey: "private" },
					{ productKind: "digital_download", productKey: "private" },
				],
			},
		});
		expect(await answer(sessionId)).toEqual({ fulfillment: "mixed", downloadItems: [1] });
		expect(boundary.order).toHaveBeenLastCalledWith(api.orders.resolvePaidDownloadOrder, {
			stripeSessionId: sessionId,
			webhookSecret: "test-webhook-secret",
		});

		boundary.order.mockResolvedValueOnce({ refunded: true });
		expect(await answer(sessionId)).toEqual({ fulfillment: "unavailable", downloadItems: [] });
		expect(boundary.retrieve).not.toHaveBeenCalled();
	});

	it("keeps session details out of the log when the read fails", async () => {
		boundary.order.mockRejectedValueOnce(new Error(`failed for ${sessionId}`));
		expect(await answer(sessionId)).toMatchObject({ status: 503 });
		expect(vi.mocked(console.error).mock.calls).toEqual([
			["Could not load checkout fulfillment details"],
		]);
	});
});

describe("watching for a late order", () => {
	const reply = vi.fn<() => Promise<object>>();
	const finish = vi.fn();
	let hidden = false;
	let stop: () => void;

	const setHidden = (value: boolean) => {
		hidden = value;
		document.dispatchEvent(new Event("visibilitychange"));
	};
	const pass = (seconds: number) => vi.advanceTimersByTimeAsync(seconds * 1000);

	beforeEach(() => {
		vi.useFakeTimers();
		vi.clearAllMocks();
		hidden = false;
		vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
		reply.mockResolvedValue({ type: "success", data: null });
		vi.stubGlobal(
			"fetch",
			vi.fn((_url: string, { signal }: { signal: AbortSignal }) =>
				Promise.race([
					reply().then((body) => new Response(JSON.stringify(body))),
					new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason))),
				]),
			),
		);
	});
	afterEach(() => {
		stop();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
		vi.useRealTimers();
	});

	it("hands over the order once and stops", async () => {
		stop = watchForOrder(sessionId, finish);
		await pass(1);
		expect(finish).not.toHaveBeenCalled();
		reply.mockResolvedValue({ type: "success", data: digital });
		await pass(1);
		expect(finish.mock.calls).toEqual([[digital]]);
		await pass(600);
		expect(fetch).toHaveBeenCalledTimes(2);
	});

	it("sends the session id in the body, never in the URL", async () => {
		stop = watchForOrder(sessionId, finish);
		await pass(1);
		const [url, init] = vi.mocked(fetch).mock.calls[0];
		expect(url).toBe("?/fulfillment");
		expect(String(init?.body)).toBe(`session_id=${sessionId}`);
	});

	it("spaces checks out and gives up after 90 seconds", async () => {
		stop = watchForOrder(sessionId, finish);
		await pass(9);
		expect(fetch).toHaveBeenCalledTimes(5);
		await pass(80);
		expect(finish).not.toHaveBeenCalled();
		await pass(1);
		expect(finish.mock.calls).toEqual([[]]);
		await pass(600);
		expect(fetch).toHaveBeenCalledTimes(12);
	});

	it("carries on after failed, broken and unanswered checks", async () => {
		reply
			.mockRejectedValueOnce(new TypeError("offline"))
			.mockResolvedValueOnce({ type: "error", error: {} })
			.mockResolvedValueOnce({ type: "failure", status: 503 })
			.mockReturnValueOnce(new Promise(() => {}))
			.mockResolvedValueOnce({ type: "success", data: digital });
		stop = watchForOrder(sessionId, finish);
		await pass(1 + 1 + 2 + 2);
		expect(fetch).toHaveBeenCalledTimes(4);
		await pass(8 + 3);
		expect(finish.mock.calls).toEqual([[digital]]);
	});

	it("stops at once when the browser no longer proves it is the buyer", async () => {
		reply.mockResolvedValue({ type: "failure", status: 403 });
		stop = watchForOrder(sessionId, finish);
		await pass(600);
		expect(fetch).toHaveBeenCalledTimes(1);
		expect(finish.mock.calls).toEqual([[undefined]]);
	});

	it("rests while the page is hidden and checks once when it is shown", async () => {
		stop = watchForOrder(sessionId, finish);
		setHidden(true);
		await pass(600);
		expect(fetch).not.toHaveBeenCalled();
		setHidden(false);
		await pass(0);
		expect(fetch).toHaveBeenCalledTimes(1);

		// Hiding mid-request drops that request and starts no other.
		reply.mockReturnValueOnce(new Promise(() => {}));
		await pass(1);
		expect(fetch).toHaveBeenCalledTimes(2);
		setHidden(true);
		await pass(600);
		expect(fetch).toHaveBeenCalledTimes(2);
		expect(finish).not.toHaveBeenCalled();
	});

	it("waits for a page opened in the background to be shown", async () => {
		hidden = true;
		stop = watchForOrder(sessionId, finish);
		await pass(600);
		expect(fetch).not.toHaveBeenCalled();
		setHidden(false);
		await pass(0);
		expect(fetch).toHaveBeenCalledTimes(1);
	});

	it("does nothing more after the page is left", async () => {
		reply.mockReturnValueOnce(new Promise(() => {}));
		stop = watchForOrder(sessionId, finish);
		await pass(1);
		stop();
		setHidden(false);
		await pass(600);
		expect(fetch).toHaveBeenCalledTimes(1);
		expect(finish).not.toHaveBeenCalled();
	});
});
