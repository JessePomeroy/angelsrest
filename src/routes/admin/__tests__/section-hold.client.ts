// Mounts the real admin layout with the real Convex client. The in-memory
// WebSocket is the server: it answers each query and records what is live.
import type { TenantAdminServerSession } from "@jessepomeroy/admin";
import { closeConvex } from "convex-svelte";
import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HOLD_MS } from "$lib/adminSectionQueries";
import Harness from "./SectionHoldHarness.svelte";

type Session = { data: { user: { email: string } } | null; isPending: boolean };
type Move = { from: { route: { id: string } }; to: { route: { id: string } } };

const boundary = vi.hoisted(() => {
	const subscribers = new Set<(value: Session) => void>();
	let session: Session = { data: null, isPending: false };
	return {
		onNavigate: undefined as ((move: Move) => void) | undefined,
		afterNavigate: undefined as (() => void) | undefined,
		subscribe(callback: (value: Session) => void) {
			subscribers.add(callback);
			callback(session);
			return () => subscribers.delete(callback);
		},
		signedInAs(email: string | null) {
			session = { data: email ? { user: { email } } : null, isPending: false };
			for (const callback of subscribers) callback(session);
		},
	};
});

vi.mock("$app/navigation", () => ({
	invalidateAll: async () => {},
	onNavigate: (callback: (move: Move) => void) => {
		boundary.onNavigate = callback;
	},
	afterNavigate: (callback: () => void) => {
		boundary.afterNavigate = callback;
	},
}));
vi.mock("$lib/auth/client", () => ({
	authClient: {
		useSession: () => ({ subscribe: boundary.subscribe }),
		convex: { token: async () => ({ data: { token: syntheticToken() } }) },
	},
}));
vi.mock("$lib/config/admin", () => ({ adminConfig: {} }));
vi.mock("@jessepomeroy/admin/core", async () => ({
	...(await import("../../../../node_modules/@jessepomeroy/admin/dist/adminSession.js")),
	setAdminConfig: () => {},
}));
const children = (anchor: unknown, props: { children?: (anchor: unknown) => void }) =>
	props.children?.(anchor);
vi.mock("@jessepomeroy/admin/components/AdminLayout", () => ({
	default: (...args: Parameters<typeof children>) => children(...args),
}));
vi.mock("@jessepomeroy/admin/components/AuthGuard", () => ({
	default: (...args: Parameters<typeof children>) => children(...args),
}));
vi.mock("@jessepomeroy/admin/components/LoadingState", () => ({ default: () => undefined }));

function syntheticToken() {
	const now = Math.floor(Date.now() / 1000);
	return `e30.${btoa(JSON.stringify({ iat: now, exp: now + 3600 })).replace(/=+$/, "")}.synthetic`;
}

const time = "AAAAAAAAAAA=";
let server: FakeServer;
let templates: string[];

class FakeServer {
	readyState = 0;
	added = 0;
	live = new Map<number, string>();
	private version = { querySet: 0, identity: 0, ts: time };
	onopen?: () => void;
	onclose?: (event: { code: number; reason: string }) => void;
	onmessage?: (event: { data: string }) => void;

	constructor() {
		server = this;
		queueMicrotask(() => {
			this.readyState = 1;
			this.onopen?.();
		});
	}
	send(data: string) {
		const message = JSON.parse(data);
		if (message.type === "Authenticate") this.answer({ identity: message.baseVersion + 1 });
		if (message.type !== "ModifyQuerySet") return;
		const asked: number[] = [];
		for (const change of message.modifications) {
			if (change.type === "Add") {
				this.added += 1;
				this.live.set(change.queryId, change.udfPath);
				asked.push(change.queryId);
			} else this.live.delete(change.queryId);
		}
		this.answer({ querySet: message.newVersion }, asked);
	}
	answer(change: Partial<typeof this.version>, queryIds = [...this.live.keys()]) {
		const startVersion = this.version;
		this.version = { ...startVersion, ...change };
		const modifications = queryIds.map((queryId) => ({
			type: "QueryUpdated",
			queryId,
			value: templates,
			logLines: [],
			journal: null,
		}));
		const message = { type: "Transition", startVersion, endVersion: this.version, modifications };
		queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(message) }));
	}
	close(code = 1000, reason = "") {
		this.readyState = 3;
		this.onclose?.({ code, reason });
	}
}

const authorized: TenantAdminServerSession = {
	status: "authorized",
	email: "first@example.test",
	tier: "full",
	isCreator: true,
};
let component: ReturnType<typeof mount<object, ReturnType<typeof Harness>>> | undefined;

function shown() {
	return document.querySelector("[data-section]")?.textContent;
}
function open(section: string, from: string) {
	boundary.onNavigate?.({
		from: { route: { id: `/admin/${from}` } },
		to: { route: { id: `/admin/${section}` } },
	});
	flushSync(() => component?.show(section));
	boundary.afterNavigate?.();
}
/** Loads the contracts section and leaves it for one without queries. */
async function leaveContracts() {
	await vi.waitFor(() => expect(shown()).toBe('["first"]'));
	open("board", "contracts");
	expect(shown()).toBe("null");
	// Convex repeats the current value to a new listener a moment later.
	await new Promise((resolve) => setTimeout(resolve, 5));
	expect(server.live.size).toBe(1);
}

beforeEach(() => {
	templates = ["first"];
	vi.stubGlobal("WebSocket", FakeServer);
	boundary.signedInAs("first@example.test");
	component = mount(Harness, {
		target: document.body,
		props: { initialSession: authorized },
	});
	flushSync();
});
afterEach(async () => {
	vi.useRealTimers();
	if (component) await unmount(component);
	component = undefined;
	await closeConvex();
	document.body.replaceChildren();
	vi.unstubAllGlobals();
});

describe("returning to an admin section", () => {
	it("shows its data at once, without asking the server again", async () => {
		await leaveContracts();
		open("contracts", "board");
		expect(shown()).toBe('["first"]');
		expect(server.added).toBe(1);
	});

	it("shows what changed while you were away, and never the old value", async () => {
		await leaveContracts();
		templates = ["second"];
		server.answer({});
		await vi.waitFor(() => expect(server.live.size).toBe(0));
		open("contracts", "board");
		const seen = [shown()];
		await vi.waitFor(() => {
			seen.push(shown());
			expect(shown()).toBe('["second"]');
		});
		expect(seen).not.toContain('["first"]');
	});

	it("loads its data again after the hold has ended", async () => {
		await vi.waitFor(() => expect(shown()).toBe('["first"]'));
		vi.useFakeTimers();
		open("board", "contracts");
		await vi.advanceTimersByTimeAsync(HOLD_MS);
		expect(server.live.size).toBe(0);
		open("contracts", "board");
		await vi.advanceTimersByTimeAsync(0);
		expect(server.added).toBe(2);
	});
});

describe("ending the hold", () => {
	it("lets go when the account loses its access", async () => {
		await leaveContracts();
		flushSync(() =>
			component?.setServerSession({ status: "unauthorized", email: "first@example.test" }),
		);
		await vi.waitFor(() => expect(server.live.size).toBe(0));
	});

	it("lets go when another account signs in, but not on a passing empty session", async () => {
		await leaveContracts();
		boundary.signedInAs(null);
		flushSync();
		await Promise.resolve();
		expect(server.live.size).toBe(1);
		boundary.signedInAs("second@example.test");
		flushSync();
		await vi.waitFor(() => expect(server.live.size).toBe(0));
	});

	it("lets go when you leave the admin", async () => {
		await leaveContracts();
		if (component) await unmount(component);
		component = undefined;
		await vi.waitFor(() => expect(server.live.size).toBe(0));
	});
});
