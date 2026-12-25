import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { load as loadDelivery } from "../../../routes/delivery/[token]/+page.server";
import { load as loadPortal } from "../../../routes/portal/[token]/+page.server";
import { readWithin } from "../readDeadline";

const query = vi.hoisted(() => vi.fn());
vi.mock("$lib/server/convexClient", () => ({ getConvex: () => ({ query }) }));
vi.mock("$env/dynamic/private", () => ({
	env: { GALLERY_WORKER_URL: "https://worker.example" },
}));

const never = () => new Promise<never>(() => {});
const portalLink = {
	token: { type: "quote", siteUrl: "studio.example", used: false },
	client: null,
	document: { _creationTime: 1, quoteNumber: "Q-1", status: "sent", packages: [] },
};
const galleryLink = {
	token: { type: "gallery", siteUrl: "studio.example" },
	client: null,
	document: { _id: "gallery", status: "published", downloadEnabled: true },
};

beforeEach(() => {
	vi.useFakeTimers();
	query.mockReset();
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
});

describe("readWithin", () => {
	it("passes on the answer or the original error and leaves no timer behind", async () => {
		const failure = new Error("provider rejected the read");
		await expect(readWithin(Promise.resolve("answer"))).resolves.toBe("answer");
		await expect(readWithin(Promise.reject(failure))).rejects.toBe(failure);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("waits the whole limit, then logs it and answers with a retryable 503", async () => {
		const settled = vi.fn();
		const waiting = readWithin(never()).catch(settled);
		await vi.advanceTimersByTimeAsync(9_999);
		expect(settled).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		await waiting;
		expect(settled).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: 503 }));
		expect(console.error).toHaveBeenCalledExactlyOnceWith("Gave up on a read after 10000 ms");
	});

	it("ignores an error that arrives after the limit", async () => {
		const late = Promise.withResolvers<never>();
		const waiting = expect(readWithin(late.promise)).rejects.toMatchObject({ status: 503 });
		await vi.advanceTimersByTimeAsync(10_000);
		await waiting;
		// Vitest fails the run on an unhandled rejection.
		late.reject(new Error("connection reset"));
		await vi.advanceTimersByTimeAsync(0);
	});
});

describe("private link pages", () => {
	const openPortal = () => loadPortal({ params: { token: "link" } } as never);
	const cookies = { get: () => "grant", delete: vi.fn() };
	const openDelivery = () => loadDelivery({ params: { token: "link" }, cookies } as never);

	it.each([
		["portal link", openPortal, []],
		["delivery link", openDelivery, []],
		["delivery images", openDelivery, [galleryLink]],
	])("answers with 503 when the %s read stalls", async (_name, open, answers) => {
		query.mockImplementation(never);
		for (const answer of answers) query.mockResolvedValueOnce(answer);
		const outcome = expect(open()).rejects.toMatchObject({ status: 503 });
		await vi.advanceTimersByTimeAsync(10_000);
		await outcome;
		expect(cookies.delete).not.toHaveBeenCalled();
	});

	it("still opens a portal link when only the studio name stalls", async () => {
		query.mockResolvedValueOnce(portalLink).mockImplementation(never);
		const page = openPortal();
		await vi.advanceTimersByTimeAsync(10_000);
		await expect(page).resolves.toMatchObject({ businessName: "studio.example" });
	});
});
