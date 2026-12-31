import { beforeEach, describe, expect, it, vi } from "vitest";
import { load } from "../+layout.server";

const { mockRequireAuthWithIdentity, mockGetSiteAdminAccess, privateEnv } = vi.hoisted(() => ({
	mockRequireAuthWithIdentity: vi.fn(),
	mockGetSiteAdminAccess: vi.fn(),
	privateEnv: {
		GALLERY_WORKER_URL: "https://staging-worker.example",
		GALLERY_ADMIN_SECRET: "synthetic-private-worker-key",
	} as Record<string, string | undefined>,
}));

vi.mock("$env/dynamic/private", () => ({ env: privateEnv }));

vi.mock("$lib/server/adminAuth", () => ({
	requireAuthWithIdentity: mockRequireAuthWithIdentity,
}));

vi.mock("$lib/server/siteAdminAuthorization", () => ({
	getSiteAdminAccess: mockGetSiteAdminAccess,
}));

describe("admin layout authorization", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		privateEnv.GALLERY_WORKER_URL = "https://staging-worker.example";
	});

	it("returns unauthenticated when the session is invalid", async () => {
		mockRequireAuthWithIdentity.mockRejectedValue(new Error("invalid session"));

		await expect(load({ cookies: {} } as never)).resolves.toEqual({
			galleryWorkerUrl: "https://staging-worker.example",
			adminSession: { status: "unauthenticated" },
		});
	});

	it.each([
		["session check", 10_000],
		["access check", 15_000],
	])(
		"answers with a retryable 503, never a signed-out state, when the %s stalls",
		async (check, limit) => {
			vi.useFakeTimers();
			try {
				const never = () => new Promise<never>(() => {});
				mockGetSiteAdminAccess.mockImplementation(never);
				mockRequireAuthWithIdentity.mockResolvedValue({
					token: "session-token",
					identity: { email: "creator@example.com", name: null, subject: "user-1" },
				});
				if (check === "session check") mockRequireAuthWithIdentity.mockImplementation(never);
				const cookies = { get: vi.fn(), set: vi.fn(), delete: vi.fn() };

				const outcome = expect(load({ cookies } as never)).rejects.toMatchObject({ status: 503 });
				await vi.advanceTimersByTimeAsync(limit);

				await outcome;
				expect(cookies.set).not.toHaveBeenCalled();
				expect(cookies.delete).not.toHaveBeenCalled();
			} finally {
				vi.useRealTimers();
			}
		},
	);

	it("returns unauthorized when identity lacks site membership", async () => {
		mockRequireAuthWithIdentity.mockResolvedValue({
			token: "session-token",
			identity: { email: "other@example.com", name: null, subject: "user-2" },
		});
		mockGetSiteAdminAccess.mockResolvedValue({ authorized: false, tier: "basic" });

		await expect(load({ cookies: {} } as never)).resolves.toEqual({
			galleryWorkerUrl: "https://staging-worker.example",
			adminSession: { status: "unauthorized", email: "other@example.com" },
		});
	});

	it("returns creator capabilities only for a stored site admin", async () => {
		mockRequireAuthWithIdentity.mockResolvedValue({
			token: "session-token",
			identity: { email: "creator@example.com", name: null, subject: "user-1" },
		});
		mockGetSiteAdminAccess.mockResolvedValue({
			authorized: true,
			tier: "full",
			enabledFeatures: ["editor"],
		});

		await expect(load({ cookies: {} } as never)).resolves.toEqual({
			galleryWorkerUrl: "https://staging-worker.example",
			adminSession: {
				status: "authorized",
				email: "creator@example.com",
				tier: "full",
				isCreator: true,
				enabledFeatures: ["editor"],
			},
		});
		expect(mockGetSiteAdminAccess).toHaveBeenCalledWith("session-token", "creator@example.com");
	});

	it("keeps unrelated admin access available without media configuration and never serializes its key", async () => {
		privateEnv.GALLERY_WORKER_URL = undefined;
		mockRequireAuthWithIdentity.mockRejectedValue(new Error("invalid session"));
		const data = await load({ cookies: {} } as never);
		expect(data.adminSession.status).toBe("unauthenticated");
		expect(data.galleryWorkerUrl).toBeUndefined();
		expect(JSON.stringify(data)).not.toContain(privateEnv.GALLERY_ADMIN_SECRET);
	});
});

describe("login confirmed while the admin opens", () => {
	const TOKEN = "confirmed-login-token";
	const access = { authorized: true, tier: "full", enabledFeatures: ["editor"] };
	const sessionCookie = { name: "__Secure-better-auth.session_token", value: "stored-session" };

	/** Better Auth answers `answer`. The checks that follow use the token in `cookieToken`. */
	function open({
		answer = async () => Response.json({ token: TOKEN }),
		cookieToken = TOKEN,
		cookies = [sessionCookie],
	}: {
		answer?: (path: string, init: RequestInit) => Promise<Response>;
		cookieToken?: string;
		cookies?: { name: string; value: string }[];
	} = {}) {
		mockRequireAuthWithIdentity.mockResolvedValue({
			token: cookieToken,
			identity: { email: "creator@example.com", name: null, subject: "user-1" },
		});
		const fetch = vi.fn(answer);
		return { fetch, data: load({ cookies: { getAll: () => cookies }, fetch } as never) };
	}

	beforeEach(() => {
		vi.clearAllMocks();
		mockGetSiteAdminAccess.mockResolvedValue(access);
	});

	it("hands the page its login token once the session and the membership are both confirmed", async () => {
		const { fetch, data } = open();

		await expect(data).resolves.toMatchObject({
			adminSession: { status: "authorized", email: "creator@example.com" },
			confirmedLoginToken: TOKEN,
		});
		expect(mockGetSiteAdminAccess).toHaveBeenCalledWith(TOKEN, "creator@example.com");
		// Extending the session here would use up the day's renewal without the browser's own check.
		expect(fetch).toHaveBeenCalledExactlyOnceWith(
			"/api/auth/convex/token?disableRefresh=true",
			expect.anything(),
		);
	});

	it("asks for the token before anything reads the token cookie", async () => {
		const answer = Promise.withResolvers<Response>();
		const { data } = open({ answer: () => answer.promise });
		await Promise.resolve();
		expect(mockRequireAuthWithIdentity).not.toHaveBeenCalled();

		answer.resolve(Response.json({ token: TOKEN }));
		await data;
		expect(mockRequireAuthWithIdentity).toHaveBeenCalledOnce();
	});

	it.each([
		["someone without site membership", { authorized: false, tier: "basic" }],
		["someone whose membership could not be read", null],
	])("gives no token to %s", async (_who, refused) => {
		mockGetSiteAdminAccess.mockResolvedValue(refused);
		const data = await open().data;

		expect(data.adminSession.status).toBe("unauthorized");
		expect(JSON.stringify(data)).not.toContain(TOKEN);
	});

	it("gives no token to someone whose session the backend does not accept", async () => {
		const { data } = open();
		mockRequireAuthWithIdentity.mockRejectedValue(new Error("invalid session"));

		expect(JSON.stringify(await data)).not.toContain(TOKEN);
		expect(mockGetSiteAdminAccess).not.toHaveBeenCalled();
	});

	it("gives no token when the checks were made with another one", async () => {
		const data = await open({ cookieToken: "token-of-another-login" }).data;

		expect(data.adminSession.status).toBe("authorized");
		expect(data).not.toHaveProperty("confirmedLoginToken");
	});

	it("does not ask for a visitor without a session", async () => {
		const { fetch, data } = open({ cookies: [{ name: "theme", value: "dark" }] });
		await data;

		expect(fetch).not.toHaveBeenCalled();
	});

	it.each<[string, () => Promise<Response>]>([
		["refuses", async () => Response.json({ code: "UNAUTHORIZED" }, { status: 401 })],
		["breaks", async () => new Response("Internal Error", { status: 500 })],
		[
			"fails with a token in its answer",
			async () => Response.json({ token: TOKEN }, { status: 500 }),
		],
		["answers nonsense", async () => new Response("<html>")],
		["answers without a token", async () => Response.json({ token: null })],
		["cannot be reached", async () => Promise.reject(new TypeError("fetch failed"))],
	])("leaves the login to the browser when the login service %s", async (_what, answer) => {
		const data = await open({ answer }).data;

		expect(data.adminSession.status).toBe("authorized");
		expect(data).not.toHaveProperty("confirmedLoginToken");
	});

	it("waits three seconds at most for the login service", async () => {
		const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
			expect(ms).toBe(3_000);
			return AbortSignal.abort(new DOMException("too slow", "TimeoutError"));
		});
		try {
			const data = await open({
				answer: async (_path, { signal }) => {
					signal?.throwIfAborted();
					return new Promise<Response>(() => {});
				},
			}).data;

			expect(data.adminSession.status).toBe("authorized");
			expect(data).not.toHaveProperty("confirmedLoginToken");
		} finally {
			timeout.mockRestore();
		}
	});
});
