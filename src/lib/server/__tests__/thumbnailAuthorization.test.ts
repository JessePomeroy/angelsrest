import { type AdminServerConfig, setServerConfig } from "@jessepomeroy/admin/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { verifySiteAdminRequest } from "$lib/server/siteAdminAuthorization";
import { GET } from "../../../routes/api/admin/galleries/image/+server";

type Call = { name: string; token: string };
type Answer = (call: Call) => unknown;

/** A Convex deployment whose answers and timing each test controls. */
const convex = vi.hoisted(() => ({
	calls: [] as Call[],
	answer: (() => null) as Answer,
}));

vi.mock("convex/browser", () => ({
	ConvexHttpClient: class {
		token = "";
		setAuth(token: string) {
			this.token = token;
		}
		async query(name: string) {
			const call = { name, token: this.token };
			convex.calls.push(call);
			return await convex.answer(call);
		}
		mutation = this.query;
	},
}));
vi.mock("$convex/api", () => ({
	api: { adminAuth: { whoami: "whoami", claimAdminAccess: "claim", checkAdminAccess: "check" } },
}));
vi.mock("$env/dynamic/public", () => ({ env: { PUBLIC_CONVEX_URL: "https://convex.test" } }));
vi.mock("$lib/config/admin", () => ({ adminConfig: { siteUrl: "angelsrest.online" } }));
vi.mock("$lib/server/adminHandler", () => ({}));

const LEG_MS = 10;
const CHECK_MS = 6 * LEG_MS;
const THUMBNAIL = "/api/admin/galleries/image";

/** Tokens that hold a membership with gallery delivery. */
let admins: Set<string>;

const member: Answer = ({ name, token }) => {
	if (name === "whoami") return { email: `${token}@example.com` };
	if (name === "claim") {
		if (!admins.has(token)) throw new Error("Not authorized");
		return null;
	}
	return admins.has(token)
		? { authorized: true, enabledFeatures: ["galleryDelivery"] }
		: { authorized: false };
};

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** One network leg to Convex, evaluation there, one leg back. */
const overNetwork =
	(answer: Answer): Answer =>
	async (call) => {
		await wait(LEG_MS);
		let result: unknown;
		let failure: unknown;
		try {
			result = await answer(call);
		} catch (error) {
			failure = error;
		}
		await wait(LEG_MS);
		if (failure) throw failure;
		return result;
	};

function request(token: string, path = THUMBNAIL, method = "GET") {
	return new Request(`https://example.test${path}?key=photo`, {
		method,
		headers: { cookie: `__Secure-better-auth.convex_jwt=${token}` },
	});
}

const verify = (token: string, path?: string, method?: string) =>
	verifySiteAdminRequest(request(token, path, method));

const callsFor = (token: string) =>
	convex.calls.filter((call) => call.token === token).map((call) => call.name);

const FULL_CHECK = ["whoami", "claim", "check"];

describe("gallery thumbnail authorization", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		admins = new Set(["owner"]);
		convex.calls.length = 0;
		convex.answer = overNetwork(member);
	});

	afterEach(async () => {
		await vi.runAllTimersAsync();
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	it("runs one check for a gallery of thumbnails requested together", async () => {
		const fetchImage = vi.fn(async () => new Response("image"));
		vi.stubGlobal("fetch", fetchImage);
		setServerConfig({
			siteUrl: "angelsrest.online",
			galleryWorkerUrl: "https://worker.test",
			galleryAdminSecret: "secret",
			verifyAdmin: verifySiteAdminRequest,
		} as AdminServerConfig);

		const responses = Promise.all(
			Array.from({ length: 500 }, (_, index) => {
				const url = new URL(`https://example.test${THUMBNAIL}`);
				url.searchParams.set(
					"key",
					`angelsrest.online/gallery/thumb/00000000-0000-4000-8000-${String(index).padStart(12, "0")}.jpg`,
				);
				const event = { url, request: new Request(url, { headers: request("owner").headers }) };
				return GET(event as Parameters<typeof GET>[0]);
			}),
		);
		await vi.runAllTimersAsync();

		for (const response of await responses) {
			expect(response.status).toBe(200);
			expect(response.headers.get("Cache-Control")).toBe("private, no-store");
		}
		expect(fetchImage).toHaveBeenCalledTimes(500);
		expect(callsFor("owner")).toEqual(FULL_CHECK);
	});

	it("keeps sharing while thumbnails arrive one after another", async () => {
		const answers = Promise.all(
			Array.from({ length: 10 * CHECK_MS }, async (_, arrivedAt) => {
				await wait(arrivedAt);
				return await verify("owner");
			}),
		);
		await vi.runAllTimersAsync();

		expect(new Set(await answers)).toEqual(new Set([true]));
		// Each check can be joined for the first two of its three calls.
		expect(callsFor("owner").filter((name) => name === "whoami")).toHaveLength(15);
	});

	it("starts a new check once the previous one has finished", async () => {
		const first = verify("owner");
		await vi.runAllTimersAsync();
		await expect(first).resolves.toBe(true);

		admins.delete("owner");
		const second = verify("owner");
		await vi.runAllTimersAsync();
		await expect(second).resolves.toBe(false);
		expect(callsFor("owner")).toEqual(["whoami", "claim", "check", "whoami", "claim"]);
	});

	it("refuses every thumbnail that arrives after the admin is revoked", async () => {
		// Half a leg apart, so moments fall on every step of a check and between them.
		const moments = Array.from({ length: 25 }, (_, index) => (index * LEG_MS) / 2);
		for (const revokedAt of moments) {
			admins = new Set(["owner"]);
			setTimeout(() => admins.delete("owner"), revokedAt);
			const thumbnails = Promise.all(
				moments.map(async (arrivedAt) => {
					await wait(arrivedAt);
					return { arrivedAt, allowed: await verify("owner") };
				}),
			);
			await vi.runAllTimersAsync();

			const late = (await thumbnails).filter(
				({ arrivedAt, allowed }) => allowed && arrivedAt > revokedAt,
			);
			expect({ revokedAt, late }).toEqual({ revokedAt, late: [] });
		}
	});

	it("never gives one session another session's answer", async () => {
		const tokens = ["owner", "stranger", "owner2", "owner", "stranger", "owne", "owner "];
		for (const first of tokens) {
			convex.calls.length = 0;
			const order = [first, ...tokens, ...tokens.toReversed()];
			const answers = Promise.all(
				order.map(async (token, index) => {
					await wait(index * 7);
					return { token, allowed: await verify(encodeURIComponent(token)) };
				}),
			);
			await vi.runAllTimersAsync();
			for (const { token, allowed } of await answers) {
				expect({ token, allowed }).toEqual({ token, allowed: token === "owner" });
			}
			expect(callsFor("stranger")).not.toContain("check");
		}
	});

	it("shares nothing with other admin routes, writes, or a request without a session", async () => {
		const answers = Promise.all([
			verify("owner"),
			verify("owner", THUMBNAIL, "POST"),
			verify("owner", "/api/admin/galleries/presign", "POST"),
			verify("owner", "/api/admin/galleries/image/other"),
			verify("owner", "/api/admin/orders"),
			verifySiteAdminRequest(new Request(`https://example.test${THUMBNAIL}`)),
		]);
		await vi.runAllTimersAsync();

		// This membership covers gallery delivery, and not orders.
		await expect(answers).resolves.toEqual([true, true, true, true, false, false]);
		expect(callsFor("owner")).toHaveLength(5 * FULL_CHECK.length);
	});

	it("refuses a member whose plan has no gallery delivery", async () => {
		convex.answer = overNetwork((call) =>
			call.name === "check" ? { authorized: true, enabledFeatures: ["orders"] } : member(call),
		);
		const answers = Promise.all([verify("owner"), verify("owner")]);
		await vi.runAllTimersAsync();
		await expect(answers).resolves.toEqual([false, false]);
	});

	it.each(FULL_CHECK)("keeps one failed %s call from failing other thumbnails", async (failing) => {
		let failures = 1;
		convex.answer = overNetwork((call) => {
			if (call.name === failing && failures-- > 0) throw new Error("connection lost");
			return member(call);
		});

		const together = Promise.all([verify("owner"), verify("owner"), verify("owner")]);
		await vi.runAllTimersAsync();
		await expect(together).resolves.toEqual([false, true, true]);

		const next = verify("owner");
		await vi.runAllTimersAsync();
		await expect(next).resolves.toBe(true);
	});

	it.each(FULL_CHECK)("stops waiting for a %s call that never answers", async (stalled) => {
		let stalls = 1;
		convex.answer = overNetwork((call) =>
			call.name === stalled && stalls-- > 0 ? new Promise(() => {}) : member(call),
		);

		const settled: string[] = [];
		void verify("owner").then(() => settled.push("stalled"));
		const waiting = verify("owner").finally(() => settled.push("waiting"));
		await vi.advanceTimersByTimeAsync(5_000);
		const next = verify("owner").finally(() => settled.push("next"));
		await vi.advanceTimersByTimeAsync(CHECK_MS);

		await expect(waiting).resolves.toBe(true);
		await expect(next).resolves.toBe(true);
		expect(settled).toHaveLength(2);
		expect(settled).not.toContain("stalled");

		// The stalled check is forgotten, so later thumbnails share again.
		convex.calls.length = 0;
		const later = Promise.all([verify("owner"), verify("owner"), verify("owner")]);
		await vi.advanceTimersByTimeAsync(CHECK_MS);
		await expect(later).resolves.toEqual([true, true, true]);
		expect(callsFor("owner")).toEqual(FULL_CHECK);
	});
});
