// The server confirms the login while it checks the session, and the page signs in
// with that answer. Better Auth's client, Convex's client and the shared guard are
// all real here. Only the network and the WebSocket are replaced.

import { convexClient } from "@convex-dev/better-auth/client/plugins";
import type { TenantAdminServerSession } from "@jessepomeroy/admin";
import { createAuthClient } from "better-auth/svelte";
import { closeConvex, getConvexClient } from "convex-svelte";
import { createRawSnippet, mount, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectAdminConvexEarly } from "$lib/adminConvexConnection";
import Harness from "./AdminSessionHarness.svelte";

const boundary = vi.hoisted(() => ({
	authClient: {} as object,
	invalidate: vi.fn<() => Promise<void>>(),
}));

vi.mock("$app/navigation", () => ({ invalidateAll: boundary.invalidate }));
vi.mock("$lib/adminFullPageReload", () => ({ reloadAdminRoot: vi.fn(), reloadAdminPage: vi.fn() }));
vi.mock("$lib/auth/client", () => ({
	authClient: new Proxy({}, { get: (_, key) => Reflect.get(boundary.authClient, key) }),
}));
vi.mock("$lib/config/admin", () => ({
	adminConfig: { isCreator: true, siteUrl: "angelsrest.online", siteName: "Test admin", api: {} },
}));
vi.mock("@jessepomeroy/admin/core", async () => ({
	...(await import("../../../../node_modules/@jessepomeroy/admin/dist/adminSession.js")),
	...(await import("../../../../node_modules/@jessepomeroy/admin/dist/config.js")),
}));
vi.mock("@jessepomeroy/admin/components/AdminLayout", () => ({
	default: (anchor: unknown, props: { children?: (anchor: unknown) => void }) =>
		props.children?.(anchor),
}));

const OWNER = "owner@example.test";
const TOKEN_LIFE_SECONDS = 900;
const authorized: TenantAdminServerSession = {
	status: "authorized",
	email: OWNER,
	tier: "full",
	isCreator: true,
};

function makeToken(name: string) {
	const iat = Math.floor(Date.now() / 1000);
	const payload = btoa(JSON.stringify({ iat, exp: iat + TOKEN_LIFE_SECONDS })).replace(/=+$/, "");
	return `eyJhbGciOiJub25lIn0.${payload}.${name}`;
}
const signedIn = (email: string) => () =>
	Response.json({ user: { id: "user", email }, session: { id: "session" } });
const signedOut = () => Response.json(null);
const never = () => new Promise<Response>(() => undefined);

type Sent = { type: string; value?: string; modifications?: unknown[] };
let sockets: FakeSocket[];
class FakeSocket {
	static readonly CONNECTING = 0;
	static readonly OPEN = 1;
	static readonly CLOSING = 2;
	static readonly CLOSED = 3;
	readonly sent: Sent[] = [];
	readyState = FakeSocket.CONNECTING;
	onopen: (() => void) | null = null;
	onclose: ((event: { code: number; reason: string }) => void) | null = null;
	onmessage: ((event: { data: string }) => void) | null = null;
	constructor() {
		sockets.push(this);
		queueMicrotask(() => {
			if (this.readyState !== FakeSocket.CONNECTING) return;
			this.readyState = FakeSocket.OPEN;
			this.onopen?.();
		});
	}
	send(data: string) {
		this.sent.push(JSON.parse(data));
	}
	receive(message: object) {
		this.onmessage?.({ data: JSON.stringify(message) });
	}
	close(code = 1000, reason = "") {
		if (this.readyState === FakeSocket.CLOSED) return;
		this.readyState = FakeSocket.CLOSED;
		this.onclose?.({ code, reason });
	}
	/** Convex accepts the login that was sent as number `login`. */
	accept(login: number) {
		this.receive({
			type: "Transition",
			startVersion: { querySet: 0, identity: login - 1, ts: "AAAAAAAAAAA=" },
			endVersion: { querySet: 0, identity: login, ts: "AAAAAAAAAAA=" },
			modifications: [],
		});
	}
	get logins() {
		return this.sent.filter((message) => message.type === "Authenticate").map(({ value }) => value);
	}
}

let answers: {
	session: () => Response | Promise<Response>;
	token: () => Response | Promise<Response>;
};
let asked: { session: number; token: number };
let component: ReturnType<typeof Harness> | undefined;

/** Opens the admin the way it arrives from the server, with `token` as the confirmed login. */
async function open(token?: string, session = authorized) {
	const page = createRawSnippet(() => ({ render: () => "<input data-page>" }));
	const harness = mount(Harness, {
		target: document.body,
		props: { initialSession: session, initialToken: token, page },
	});
	component = harness;
	await vi.advanceTimersByTimeAsync(50);
	return harness;
}
const pageField = () => document.querySelector<HTMLInputElement>("[data-page]");
/** Lets time pass on a healthy connection. Convex reconnects when the server stops pinging. */
async function pass(seconds: number) {
	for (let left = seconds; left > 0; left -= 20) {
		sockets.at(-1)?.receive({ type: "Ping" });
		await vi.advanceTimersByTimeAsync(Math.min(left, 20) * 1000);
	}
}

beforeEach(() => {
	vi.useFakeTimers();
	sockets = [];
	asked = { session: 0, token: 0 };
	answers = {
		session: signedIn(OWNER),
		token: () => Response.json({ token: makeToken(`browser-${asked.token}`) }),
	};
	vi.stubGlobal("WebSocket", FakeSocket);
	vi.stubGlobal("fetch", async (input: string | URL | Request) => {
		const path = new URL(input instanceof Request ? input.url : input, location.origin).pathname;
		const kind = { "/api/auth/get-session": "session", "/api/auth/convex/token": "token" }[path];
		if (kind !== "session" && kind !== "token") throw new Error(`Unexpected request: ${path}`);
		asked[kind] += 1;
		return answers[kind]();
	});
	boundary.invalidate.mockReset().mockResolvedValue();
	boundary.authClient = createAuthClient({
		baseURL: location.origin,
		plugins: [convexClient()],
	});
});
afterEach(async () => {
	if (component) await unmount(component);
	component = undefined;
	await closeConvex();
	await vi.runOnlyPendingTimersAsync();
	document.body.replaceChildren();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe("admin opened with a login the server has confirmed", () => {
	it("opens and signs in with it, while the browser's own check is still on its way", async () => {
		answers.session = never;
		const token = makeToken("server");
		await open(token);

		expect(pageField()).not.toBeNull();
		expect(sockets).toHaveLength(1);
		expect(sockets[0].logins).toEqual([token]);
		expect(asked).toEqual({ session: 1, token: 0 });
	});

	it("stays closed until the browser has checked when the server confirmed nothing", async () => {
		const answer = Promise.withResolvers<Response>();
		answers.session = () => answer.promise;
		await open();
		expect(pageField()).toBeNull();

		answer.resolve(signedIn(OWNER)());
		await vi.advanceTimersByTimeAsync(50);
		expect(pageField()).not.toBeNull();
		expect(sockets[0].logins).toHaveLength(1);
		expect(asked).toEqual({ session: 1, token: 1 });
	});

	it("renews it through Better Auth shortly before it ends", async () => {
		await open(makeToken("server"));
		sockets[0].accept(1);
		await pass(TOKEN_LIFE_SECONDS - 20);
		expect(asked.token).toBe(0);

		await pass(10);
		expect(asked.token).toBe(1);
		expect(sockets).toHaveLength(1);
		expect(sockets[0].logins).toHaveLength(2);
		expect(sockets[0].logins[1]).toMatch(/browser-1$/);
	});

	it("asks for another one when Convex refuses it", async () => {
		await open(makeToken("server"));
		sockets[0].receive({
			type: "AuthError",
			error: "Could not verify token",
			baseVersion: 0,
			authUpdateAttempted: true,
		});
		await vi.advanceTimersByTimeAsync(5000);

		expect(asked.token).toBeGreaterThan(0);
		expect(sockets).toHaveLength(2);
		expect(sockets[1].logins[0]).toMatch(/browser-\d$/);
		expect(pageField()).not.toBeNull();
	});

	it("uses it for one sign-in only", async () => {
		const token = makeToken("server");
		const harness = await open(token);
		sockets[0].accept(1);
		harness.setServerSession({ status: "unauthorized", email: OWNER });
		await vi.advanceTimersByTimeAsync(50);
		expect(pageField()).toBeNull();

		harness.setServerSession(authorized, token);
		await vi.advanceTimersByTimeAsync(50);
		expect(asked.token).toBe(1);
		expect(sockets.at(-1)?.logins.at(-1)).toMatch(/browser-1$/);
	});

	it.each(["an opened admin", "someone who just signed in"])(
		"does not sign in again when a later check brings a newer one, for %s",
		async (who) => {
			const token = makeToken("server");
			const signedInJustNow = who === "someone who just signed in";
			const harness = await open(
				signedInJustNow ? undefined : token,
				signedInJustNow ? { status: "unauthenticated" } : authorized,
			);
			if (signedInJustNow) harness.setServerSession(authorized, token);
			await vi.advanceTimersByTimeAsync(50);
			sockets[0].accept(1);
			const field = pageField();
			expect(field).not.toBeNull();
			expect(sockets[0].logins).toEqual([token]);

			harness.setServerSession({ ...authorized }, makeToken("newer"));
			await vi.advanceTimersByTimeAsync(1000);
			expect(sockets).toHaveLength(1);
			expect(sockets[0].logins).toEqual([token]);
			expect(asked.token).toBe(0);
			expect(pageField()).toBe(field);
		},
	);

	it("shows the sign-in form as soon as the browser hears the session is over", async () => {
		const answer = Promise.withResolvers<Response>();
		answers.session = () => answer.promise;
		await open(makeToken("server"));
		expect(pageField()).not.toBeNull();

		answer.resolve(signedOut());
		await vi.advanceTimersByTimeAsync(50);
		expect(pageField()).toBeNull();
		expect(document.querySelector("input[type=password]")).not.toBeNull();
	});

	it("closes, and has the server check again, when the browser is signed in as someone else", async () => {
		answers.session = signedIn("another@example.test");
		boundary.invalidate.mockReturnValue(new Promise(() => undefined));
		await open(makeToken("server"));

		expect(pageField()).toBeNull();
		expect(boundary.invalidate).toHaveBeenCalledOnce();
	});

	it.each<[string, () => Response | Promise<Response>]>([
		["fails", () => new Response("Internal Error", { status: 500 })],
		["is cut off", () => Promise.reject(new TypeError("Failed to fetch"))],
	])("keeps the page and its text when the browser's check %s", async (_what, session) => {
		const answer = Promise.withResolvers<void>();
		answers.session = () => answer.promise.then(session);
		await open(makeToken("server"));
		const field = pageField();
		if (field) field.value = "half-typed";

		answer.resolve();
		await vi.advanceTimersByTimeAsync(20_000);
		expect(field?.isConnected).toBe(true);
		expect(field?.value).toBe("half-typed");
	});
});

describe("connection opened before the login is known", () => {
	it("carries nothing until the layout signs in, and is the one the layout uses", async () => {
		connectAdminConvexEarly();
		const early = getConvexClient();
		await vi.advanceTimersByTimeAsync(1000);
		expect(sockets).toHaveLength(1);
		expect(sockets[0].logins).toEqual([]);
		expect(sockets[0].sent.flatMap(({ modifications = [] }) => modifications)).toEqual([]);

		await open(makeToken("server"));
		expect(getConvexClient()).toBe(early);
		expect(sockets).toHaveLength(1);
		expect(sockets[0].logins).toHaveLength(1);

		sockets[0].accept(1);
		await pass(TOKEN_LIFE_SECONDS - 20);
		expect(sockets[0].logins).toHaveLength(1);
		await pass(10);
		expect(sockets[0].logins).toHaveLength(2);
	});

	it("does not hide a login token that never arrives", async () => {
		connectAdminConvexEarly();
		await vi.advanceTimersByTimeAsync(1000);
		answers.token = never;
		await open();
		await vi.advanceTimersByTimeAsync(15_100);

		expect(pageField()).toBeNull();
		expect(document.body.textContent).toContain("could not verify your session");
	});

	it("does not hide it either when the first answer was empty", async () => {
		connectAdminConvexEarly();
		await vi.advanceTimersByTimeAsync(1000);
		answers.token = () => (asked.token === 1 ? new Response(null, { status: 401 }) : never());
		await open();
		await vi.advanceTimersByTimeAsync(15_100);

		expect(asked.token).toBe(2);
		expect(pageField()).toBeNull();
		expect(document.body.textContent).toContain("could not verify your session");
	});

	it("keeps offering the sign-in when both answers are empty", async () => {
		connectAdminConvexEarly();
		answers.token = () => new Response(null, { status: 401 });
		await open();
		await pass(20);

		expect(asked.token).toBe(2);
		expect(document.body.textContent).toContain("your session expired");
	});
});
