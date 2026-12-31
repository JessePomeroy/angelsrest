// Keep convex-svelte and Convex 1.42 real. The in-memory WebSocket is the
// transport boundary, and the test uses only installed public client APIs.
import { makeFunctionReference } from "convex/server";
import { closeConvex, getConvexClient } from "convex-svelte";
import { createRawSnippet, mount, tick, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AdminRouteLayout from "../+layout.svelte";
import SessionHarness from "./AdminSessionHarness.svelte";

type SessionValue = {
	data: { user: { email: string } } | null;
	isPending: boolean;
};

type SignOutResult = {
	data: { success: boolean } | null;
	error: { message: string; status: number; statusText: string } | null;
};

const authHarness = vi.hoisted(() => {
	const subscribers = new Set<(value: SessionValue) => void>();
	let session: SessionValue = {
		data: { user: { email: "creator@example.com" } },
		isPending: false,
	};
	const signOut = vi.fn<(...args: unknown[]) => Promise<unknown>>();
	const token =
		vi.fn<() => Promise<{ data: { token: string } | null; error?: { status: number } | null }>>();
	const unchangedMethod = vi.fn();
	const client = {
		convex: { token },
		signOut,
		unchangedMethod,
		useSession: () => ({
			subscribe(callback: (value: SessionValue) => void) {
				subscribers.add(callback);
				callback(session);
				return () => subscribers.delete(callback);
			},
		}),
	};

	return {
		client,
		signOut,
		token,
		unchangedMethod,
		configuredClient: null as typeof client | null,
		configureWorker: vi.fn<(url?: string) => void>(),
		emitSession(value: SessionValue) {
			session = value;
			for (const subscriber of subscribers) subscriber(value);
		},
		reset() {
			subscribers.clear();
			session = {
				data: { user: { email: "creator@example.com" } },
				isPending: false,
			};
		},
	};
});

const navigationHarness = vi.hoisted(() => ({
	invalidateAll: vi.fn<() => Promise<void>>(),
}));

const reloadHarness = vi.hoisted(() => ({
	reloadAdminRoot: vi.fn<() => void>(),
	events: [] as string[],
}));

vi.mock("$app/environment", () => ({ browser: true }));
vi.mock("$app/navigation", () => ({ invalidateAll: navigationHarness.invalidateAll }));
vi.mock("$lib/adminFullPageReload", () => ({
	reloadAdminRoot: reloadHarness.reloadAdminRoot,
}));
vi.mock("$lib/auth/client", () => ({ authClient: authHarness.client }));
vi.mock("$lib/config/admin", () => ({ adminConfig: {} }));
vi.mock("@jessepomeroy/admin/core", async () => {
	const renderChildren = (anchor: unknown, props: { children?: (anchor: unknown) => void }) =>
		props.children?.(anchor);

	return {
		...(await import("../../../../node_modules/@jessepomeroy/admin/dist/adminSession.js")),
		AdminLayout: renderChildren,
		AuthGuard: renderChildren,
		LoadingState: () => undefined,
		setAdminConfig: (config: {
			authClient?: typeof authHarness.client;
			galleryWorkerUrl?: string;
		}) => {
			authHarness.configuredClient = config.authClient ?? null;
			authHarness.configureWorker(config.galleryWorkerUrl);
		},
	};
});

type ClientMessage = {
	type: string;
	tokenType?: string;
	value?: string;
	modifications?: Array<{
		type: string;
		udfPath?: string;
	}>;
};

type AuthErrorMessage = {
	type: "AuthError";
	error: string;
	baseVersion: number;
	authUpdateAttempted: boolean;
};

type ServerMessage = {
	type: "Transition";
	startVersion: { querySet: number; identity: number; ts: string };
	endVersion: { querySet: number; identity: number; ts: string };
	modifications: Array<{
		type: "QueryUpdated";
		queryId: number;
		value: unknown;
		logLines: string[];
		journal: null;
	}>;
};

type RecordedMessage = {
	socketId: number;
	message: ClientMessage;
};

function parseClientMessage(data: unknown): ClientMessage {
	if (typeof data !== "string") throw new Error("Expected a text WebSocket message");

	const value: unknown = JSON.parse(data);
	if (!value || typeof value !== "object" || !("type" in value)) {
		throw new Error("Expected a Convex client message");
	}
	return value as ClientMessage;
}

function addsQuery(message: ClientMessage, udfPath: string) {
	return (
		message.type === "ModifyQuerySet" &&
		message.modifications?.some(
			(modification) => modification.type === "Add" && modification.udfPath === udfPath,
		) === true
	);
}

function authenticatesUser(message: ClientMessage) {
	return message.type === "Authenticate" && message.tokenType === "User";
}

function revokesUser(message: ClientMessage) {
	return message.type === "Authenticate" && message.tokenType === "None";
}

function deferred<T>() {
	let resolve!: (value: T | PromiseLike<T>) => void;
	const promise = new Promise<T>((resolvePromise) => {
		resolve = resolvePromise;
	});
	return { promise, resolve };
}

const TOKEN_LIFE_SECONDS = 900;

function makeToken(index: number) {
	const iat = Math.floor(Date.now() / 1000);
	const payload = btoa(JSON.stringify({ iat, exp: iat + TOKEN_LIFE_SECONDS }))
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replace(/=+$/, "");
	return `eyJhbGciOiJub25lIn0.${payload}.test-${index}`;
}

function getConfiguredAuthClient() {
	if (!authHarness.configuredClient) {
		throw new Error("Expected setAdminConfig to receive an auth client");
	}
	return authHarness.configuredClient;
}

const adminSession = {
	status: "authorized" as const,
	email: "creator@example.com",
	tier: "full" as const,
	isCreator: true,
};

const authorizedData = {
	galleryWorkerUrl: "https://staging-worker.example",
	isPreview: false,
	siteSettings: {
		artistName: "Jesse Pomeroy",
		siteTitle: "Angel's Rest",
		tagline: "Photography and visual art",
		logoUrl: null,
		socialLinks: [],
		seo: {
			description: "Photography by Jesse Pomeroy",
			ogImageUrl: null,
			keywords: [],
		},
	},
	adminSession,
};

describe("admin layout Convex auth protocol and lifecycle", () => {
	let autoFinishSocketClose: boolean;
	let component: ReturnType<typeof mount> | null;
	let records: RecordedMessage[];
	let sockets: InMemoryWebSocket[];
	let tokenRequestCount: number;

	class InMemoryWebSocket {
		static readonly CONNECTING = 0;
		static readonly OPEN = 1;
		static readonly CLOSING = 2;
		static readonly CLOSED = 3;

		readonly closeRequested = deferred<void>();
		readonly id: number;
		onopen: (() => void) | null = null;
		onclose: ((event: { code: number; reason: string }) => void) | null = null;
		onerror: ((event: { message: string }) => void) | null = null;
		onmessage: ((event: { data: string }) => void) | null = null;
		readyState = InMemoryWebSocket.CONNECTING;
		private closeCode = 1000;
		private closeReason = "";

		constructor(_url: string | URL) {
			this.id = sockets.length;
			sockets.push(this);
			queueMicrotask(() => {
				if (this.readyState !== InMemoryWebSocket.CONNECTING) return;
				this.readyState = InMemoryWebSocket.OPEN;
				this.onopen?.();
			});
		}

		send(data: unknown) {
			records.push({ socketId: this.id, message: parseClientMessage(data) });
		}

		receive(message: ServerMessage | AuthErrorMessage | { type: "Ping" }) {
			if (this.readyState !== InMemoryWebSocket.OPEN) {
				throw new Error("Expected an open WebSocket");
			}
			this.onmessage?.({ data: JSON.stringify(message) });
		}

		close(code = 1000, reason = "") {
			if (
				this.readyState === InMemoryWebSocket.CLOSING ||
				this.readyState === InMemoryWebSocket.CLOSED
			) {
				return;
			}
			this.closeCode = code;
			this.closeReason = reason;
			this.readyState = InMemoryWebSocket.CLOSING;
			reloadHarness.events.push(`close-request:${this.id}`);
			this.closeRequested.resolve();
			if (autoFinishSocketClose) this.finishClose();
		}

		finishClose() {
			if (this.readyState === InMemoryWebSocket.CLOSED) return;
			this.readyState = InMemoryWebSocket.CLOSED;
			reloadHarness.events.push(`closed:${this.id}`);
			this.onclose?.({ code: this.closeCode, reason: this.closeReason });
		}
	}

	function messagesFor(socket: InMemoryWebSocket) {
		return records
			.filter((record) => record.socketId === socket.id)
			.map((record) => record.message);
	}

	function mountAuthorizedLayout(
		children = createRawSnippet(() => ({ render: () => "<div data-admin-child></div>" })),
	) {
		component = mount(AdminRouteLayout, {
			target: document.body,
			props: { data: authorizedData, children },
		});
		return getConvexClient();
	}

	function confirmUser(
		socket: InMemoryWebSocket,
		startIdentity: number,
		endIdentity: number,
		includeInitialQuery: boolean,
	) {
		socket.receive({
			type: "Transition",
			startVersion: {
				querySet: includeInitialQuery ? 0 : 1,
				identity: startIdentity,
				ts: "AAAAAAAAAAA=",
			},
			endVersion: {
				querySet: 1,
				identity: endIdentity,
				ts: "AAAAAAAAAAA=",
			},
			modifications: includeInitialQuery
				? [
						{
							type: "QueryUpdated",
							queryId: 0,
							value: null,
							logLines: [],
							journal: null,
						},
					]
				: [],
		});
	}

	const crmClients = makeFunctionReference<"query", Record<string, never>, unknown>(
		"crm:listClients",
	);

	function mountReturnVisit(session: { status: "unauthenticated" } | typeof adminSession) {
		const page = createRawSnippet(() => ({
			render: () => "<div data-page-query></div>",
			setup: () => getConvexClient().onUpdate(crmClients, {}, () => undefined),
		}));
		const harness = mount(SessionHarness, {
			target: document.body,
			props: { initialSession: session, page },
		});
		component = harness;
		return harness;
	}

	const pageIsOpen = () => document.querySelector("[data-page-query]") !== null;
	const pageQueries = () => records.filter(({ message }) => addsQuery(message, "crm:listClients"));

	beforeEach(() => {
		autoFinishSocketClose = true;
		component = null;
		records = [];
		sockets = [];
		tokenRequestCount = 0;
		authHarness.reset();
		authHarness.signOut.mockReset();
		authHarness.token.mockReset();
		authHarness.token.mockImplementation(async () => {
			tokenRequestCount += 1;
			return { data: { token: makeToken(tokenRequestCount) } };
		});
		authHarness.unchangedMethod.mockReset();
		authHarness.configuredClient = null;
		authHarness.configureWorker.mockReset();
		navigationHarness.invalidateAll.mockReset();
		navigationHarness.invalidateAll.mockResolvedValue();
		reloadHarness.events.length = 0;
		reloadHarness.reloadAdminRoot.mockReset();
		reloadHarness.reloadAdminRoot.mockImplementation(() => {
			reloadHarness.events.push("reload:/admin");
		});

		vi.stubGlobal("WebSocket", InMemoryWebSocket as unknown as typeof WebSocket);
		vi.stubGlobal(
			"fetch",
			vi.fn(() => Promise.reject(new Error("legacy token endpoint called"))),
		);
	});

	afterEach(async () => {
		autoFinishSocketClose = true;
		for (const socket of sockets) {
			if (socket.readyState === InMemoryWebSocket.CLOSING) socket.finishClose();
		}
		if (component) await unmount(component);
		await closeConvex();
		document.body.replaceChildren();
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	it("authenticates from server initialState before queries and ignores transient session null", async () => {
		const initialQuery = makeFunctionReference<"query", Record<string, never>, unknown>(
			"products:list",
		);
		const navigationQuery = makeFunctionReference<"query", Record<string, never>, unknown>(
			"quotes:list",
		);
		let unsubscribeInitial: (() => void) | undefined;
		const children = createRawSnippet(() => {
			unsubscribeInitial = getConvexClient().onUpdate(initialQuery, {}, () => undefined);
			return { render: () => "<div data-protected-query></div>" };
		});

		const client = mountAuthorizedLayout(children);
		expect(authHarness.configureWorker).toHaveBeenLastCalledWith(authorizedData.galleryWorkerUrl);
		await vi.waitFor(() => {
			const messages = messagesFor(sockets[0]);
			expect(messages.some(authenticatesUser)).toBe(true);
			expect(messages.some((message) => addsQuery(message, "products:list"))).toBe(true);
		});

		const messages = messagesFor(sockets[0]);
		const userIndex = messages.findIndex(authenticatesUser);
		const queryIndex = messages.findIndex((message) => addsQuery(message, "products:list"));
		expect(userIndex).toBeLessThan(queryIndex);

		const messageStart = records.length;
		authHarness.emitSession({ data: null, isPending: false });
		await tick();
		const unsubscribeNavigation = client.onUpdate(navigationQuery, {}, () => undefined);
		await vi.waitFor(() => {
			expect(
				records.slice(messageStart).some((record) => addsQuery(record.message, "quotes:list")),
			).toBe(true);
		});

		expect(records.slice(messageStart).some((record) => revokesUser(record.message))).toBe(false);
		expect(reloadHarness.events.some((event) => event.startsWith("close-request"))).toBe(false);
		expect(reloadHarness.reloadAdminRoot).not.toHaveBeenCalled();

		authHarness.emitSession({
			data: { user: { email: "creator@example.com" } },
			isPending: false,
		});
		unsubscribeNavigation();
		unsubscribeInitial?.();
	});

	it("signs in before the page's first query when the server renews an expired token", async () => {
		const refresh = deferred<void>();
		navigationHarness.invalidateAll.mockReturnValue(refresh.promise);
		const harness = mountReturnVisit({ status: "unauthenticated" });
		await vi.waitFor(() => expect(navigationHarness.invalidateAll).toHaveBeenCalledOnce());
		await vi.waitFor(() => expect(sockets[0].readyState).toBe(InMemoryWebSocket.OPEN));
		expect(pageIsOpen()).toBe(false);
		expect(authHarness.token).not.toHaveBeenCalled();

		harness.setServerSession(adminSession);
		await tick();
		refresh.resolve();
		await vi.waitFor(() => expect(pageQueries()).toHaveLength(1));
		expect(authHarness.token).toHaveBeenCalledOnce();
		const sent = records.map(({ message }) => message);
		expect(sent.findIndex(authenticatesUser)).toBeGreaterThan(-1);
		expect(sent.findIndex(authenticatesUser)).toBeLessThan(
			sent.findIndex((message) => addsQuery(message, "crm:listClients")),
		);
	});

	it("signs in again before the page's queries after access is refused and restored", async () => {
		const harness = mountReturnVisit(adminSession);
		await vi.waitFor(() => expect(pageQueries()).toHaveLength(1));

		harness.setServerSession({ status: "unauthorized", email: adminSession.email });
		await vi.waitFor(() => expect(pageIsOpen()).toBe(false));

		const restored = records.length;
		harness.setServerSession(adminSession);
		await vi.waitFor(() => expect(pageQueries()).toHaveLength(2));
		const sent = records.slice(restored).map(({ message }) => message);
		expect(sent.findIndex(authenticatesUser)).toBeGreaterThan(-1);
		expect(sent.findIndex(authenticatesUser)).toBeLessThan(
			sent.findIndex((message) => addsQuery(message, "crm:listClients")),
		);
	});

	it("leaves loading, and sends no query, when the token request never answers", async () => {
		vi.useFakeTimers();
		authHarness.token.mockReturnValue(new Promise(() => undefined));
		mountReturnVisit(adminSession);
		await vi.advanceTimersByTimeAsync(14_900);
		expect(pageIsOpen()).toBe(true);
		await vi.advanceTimersByTimeAsync(200);
		expect(pageIsOpen()).toBe(false);
		expect(document.body.textContent).toContain("could not verify your session");
		expect(pageQueries()).toHaveLength(0);
	});

	it("does not mistake a very slow first query for a failed sign-in", async () => {
		vi.useFakeTimers();
		const token = deferred<{ data: { token: string } }>();
		authHarness.token.mockReturnValueOnce(token.promise);
		mountReturnVisit(adminSession);
		await vi.advanceTimersByTimeAsync(100);
		expect(sockets[0].readyState).toBe(InMemoryWebSocket.OPEN);
		token.resolve({ data: { token: makeToken(1) } });
		await vi.advanceTimersByTimeAsync(20_000);
		expect(pageQueries()).toHaveLength(1);
		expect(pageIsOpen()).toBe(true);
		expect(document.querySelector(".admin-session-recovery")).toBeNull();
	});

	it("keeps a signed-in page open through a long connection drop", async () => {
		vi.useFakeTimers();
		mountReturnVisit(adminSession);
		await vi.advanceTimersByTimeAsync(100);
		confirmUser(sockets[0], 0, 1, true);
		await vi.advanceTimersByTimeAsync(100);
		expect(pageIsOpen()).toBe(true);

		vi.stubGlobal(
			"WebSocket",
			class {
				onclose: ((event: { code: number; reason: string }) => void) | null = null;
				constructor() {
					queueMicrotask(() => this.onclose?.({ code: 1006, reason: "offline" }));
				}
				close() {}
			},
		);
		sockets[0].close(1006, "offline");
		await vi.advanceTimersByTimeAsync(60_000);
		expect(pageIsOpen()).toBe(true);
		expect(document.querySelector(".admin-session-recovery")).toBeNull();
	});

	/** Opens a signed-in page with half-typed text. Its token request is answered and confirmed. */
	async function openPageWithText() {
		vi.useFakeTimers();
		const harness = mountReturnVisit(adminSession);
		await vi.advanceTimersByTimeAsync(100);
		confirmUser(sockets[0], 0, 1, true);
		const input = document.createElement("input");
		input.value = "half-typed";
		document.querySelector("[data-page-query]")?.append(input);
		return { harness, input };
	}
	const signInsOn = (socket: InMemoryWebSocket) =>
		messagesFor(socket).filter(authenticatesUser).length;
	/** Lets time pass on a healthy connection. Convex reconnects when the server stops pinging. */
	async function pass(seconds: number) {
		for (let left = seconds; left > 0; left -= 20) {
			sockets[0].receive({ type: "Ping" });
			await vi.advanceTimersByTimeAsync(Math.min(left, 20) * 1000);
		}
	}
	const untilRenewal = () => pass(TOKEN_LIFE_SECONDS - 10);
	const failWith = (status: number) => ({ data: null, error: { status } });

	it("asks for one token when it opens, and renews it through Better Auth before it ends", async () => {
		await openPageWithText();
		await pass(TOKEN_LIFE_SECONDS - 20);
		expect(authHarness.token).toHaveBeenCalledOnce();
		expect(signInsOn(sockets[0])).toBe(1);

		await pass(10);
		expect(authHarness.token).toHaveBeenCalledTimes(2);
		expect(signInsOn(sockets[0])).toBe(2);
		expect(sockets).toHaveLength(1);
		expect(fetch).not.toHaveBeenCalled();
	});

	it("renews the login all through a working day without touching the page", async () => {
		const { input } = await openPageWithText();
		const renewalsInNineHours = 36;
		for (let renewal = 1; renewal <= renewalsInNineHours; renewal++) {
			await untilRenewal();
			expect(signInsOn(sockets[0])).toBe(renewal + 1);
			confirmUser(sockets[0], renewal, renewal + 1, false);
		}
		expect(authHarness.token).toHaveBeenCalledTimes(renewalsInNineHours + 1);
		expect(sockets).toHaveLength(1);
		expect(input.isConnected).toBe(true);
		expect(input.value).toBe("half-typed");
	});

	it.each([500, 429])("keeps the page and its text when a renewal answers %i", async (status) => {
		const { input } = await openPageWithText();
		authHarness.token.mockResolvedValueOnce(failWith(status));
		await untilRenewal();
		expect(authHarness.token).toHaveBeenCalledTimes(2);
		expect(signInsOn(sockets[0])).toBe(1);

		await vi.advanceTimersByTimeAsync(1000);
		expect(authHarness.token).toHaveBeenCalledTimes(3);
		expect(signInsOn(sockets[0])).toBe(2);
		expect(sockets).toHaveLength(1);
		expect(input.isConnected).toBe(true);
		expect(input.value).toBe("half-typed");
	});

	it("signs in again and reloads live data when the token ended without a connection", async () => {
		const { input } = await openPageWithText();
		authHarness.token.mockRejectedValue(new TypeError("Failed to fetch"));
		sockets[0].receive({
			type: "AuthError",
			error: "Token expired",
			baseVersion: 0,
			authUpdateAttempted: false,
		});
		await vi.advanceTimersByTimeAsync(300_000);
		expect(sockets).toHaveLength(1);
		expect(input.isConnected).toBe(true);

		authHarness.token.mockImplementation(async () => ({ data: { token: makeToken(9) } }));
		window.dispatchEvent(new Event("online"));
		await vi.advanceTimersByTimeAsync(100);
		expect(sockets).toHaveLength(2);
		expect(signInsOn(sockets[1])).toBe(1);
		expect(messagesFor(sockets[1]).some((sent) => addsQuery(sent, "crm:listClients"))).toBe(true);
		expect(input.isConnected).toBe(true);
		expect(input.value).toBe("half-typed");
	});

	it.each(["at the renewal", "after a failed renewal"])(
		"closes the page at once when the session has ended, told %s",
		async (moment) => {
			const { input } = await openPageWithText();
			if (moment === "after a failed renewal") {
				authHarness.token.mockResolvedValueOnce(failWith(500));
			}
			authHarness.token.mockResolvedValue(failWith(401));
			await untilRenewal();
			if (moment === "after a failed renewal") await vi.advanceTimersByTimeAsync(500);
			await tick();
			expect(input.isConnected).toBe(false);
			expect(document.body.textContent).toContain("your session expired.");

			const asked = authHarness.token.mock.calls.length;
			await vi.advanceTimersByTimeAsync(3_600_000);
			expect(authHarness.token).toHaveBeenCalledTimes(asked);
		},
	);

	it.each(["loses access", "leaves the admin"])(
		"stops asking for a token when the admin %s",
		async (reason) => {
			const { harness } = await openPageWithText();
			authHarness.token.mockResolvedValue(failWith(500));
			await untilRenewal();
			await vi.advanceTimersByTimeAsync(5000);
			const asked = authHarness.token.mock.calls.length;
			expect(asked).toBeGreaterThan(2);

			if (reason === "loses access") {
				harness.setServerSession({ status: "unauthorized", email: adminSession.email });
			} else {
				component = null;
				await unmount(harness);
			}
			await tick();
			window.dispatchEvent(new Event("online"));
			await vi.advanceTimersByTimeAsync(3_600_000);
			expect(authHarness.token).toHaveBeenCalledTimes(asked);
		},
	);

	it("offers an explicit recovery when the authenticated session cannot mint a token", async () => {
		authHarness.token.mockResolvedValue({ data: null });
		mountAuthorizedLayout();

		await vi.waitFor(() => {
			expect(document.body.textContent).toContain("your session expired.");
		});
		const button = document.querySelector<HTMLButtonElement>(".admin-session-recovery button");
		expect(button?.textContent).toBe("sign in again");
		button?.click();
		expect(reloadHarness.reloadAdminRoot).toHaveBeenCalledOnce();
	});

	it("closes a paused authenticated connection before reload and blocks stale auth work", async () => {
		const initialQuery = makeFunctionReference<"query", Record<string, never>, unknown>(
			"products:list",
		);
		const pausedQuery = makeFunctionReference<"query", Record<string, never>, unknown>(
			"crm:listClients",
		);
		const lateQuery = makeFunctionReference<"query", Record<string, never>, unknown>("quotes:list");
		const loginQuery = makeFunctionReference<"query", Record<string, never>, unknown>(
			"invoices:list",
		);
		let unsubscribeInitial: (() => void) | undefined;
		const children = createRawSnippet(() => {
			unsubscribeInitial = getConvexClient().onUpdate(initialQuery, {}, () => undefined);
			return { render: () => "<div data-protected-query></div>" };
		});

		const oldClient = mountAuthorizedLayout(children);
		const oldSocket = sockets[0];
		await vi.waitFor(() => {
			const messages = messagesFor(oldSocket);
			expect(messages.some(authenticatesUser)).toBe(true);
			expect(messages.some((message) => addsQuery(message, "products:list"))).toBe(true);
		});

		confirmUser(oldSocket, 0, 1, true);

		const staleToken = deferred<string | null>();
		const staleFetchStarted = deferred<void>();
		oldClient.setAuth(
			async () => {
				staleFetchStarted.resolve();
				return staleToken.promise;
			},
			() => undefined,
		);
		await staleFetchStarted.promise;

		const pausedMessageStart = records.length;
		const unsubscribePaused = oldClient.onUpdate(pausedQuery, {}, () => undefined);
		await Promise.resolve();
		expect(oldSocket.readyState).toBe(InMemoryWebSocket.OPEN);
		expect(
			records
				.slice(pausedMessageStart)
				.some((record) => addsQuery(record.message, "crm:listClients")),
		).toBe(false);

		autoFinishSocketClose = false;
		const signOutResult: SignOutResult = { data: { success: true }, error: null };
		const signOutArgs = { fetchOptions: { headers: { "x-test-sign-out": "true" } } };
		authHarness.signOut.mockResolvedValueOnce(signOutResult);
		const signOutPromise = getConfiguredAuthClient().signOut(signOutArgs);

		await oldSocket.closeRequested.promise;
		expect(authHarness.signOut).toHaveBeenCalledWith(signOutArgs);
		expect(reloadHarness.reloadAdminRoot).not.toHaveBeenCalled();
		expect(() => getConvexClient()).toThrow("Convex client not initialized");

		const afterCloseRequest = records.length;
		const unsubscribeDuringClose = oldClient.onUpdate(lateQuery, {}, () => undefined);
		await Promise.resolve();
		expect(records).toHaveLength(afterCloseRequest);

		oldSocket.finishClose();
		await expect(signOutPromise).resolves.toBe(signOutResult);
		expect(reloadHarness.events).toEqual(["close-request:0", "closed:0", "reload:/admin"]);

		const afterSignOut = records.length;
		const unsubscribeAfterClose = oldClient.onUpdate(lateQuery, {}, () => undefined);
		staleToken.resolve(makeToken(99));
		await Promise.resolve();
		await Promise.resolve();
		expect(records).toHaveLength(afterSignOut);
		expect(sockets).toHaveLength(1);

		if (component) await unmount(component);
		component = null;
		authHarness.reset();
		authHarness.configuredClient = null;
		document.body.replaceChildren();

		let unsubscribeLogin: (() => void) | undefined;
		const loginChildren = createRawSnippet(() => {
			unsubscribeLogin = getConvexClient().onUpdate(loginQuery, {}, () => undefined);
			return { render: () => "<div data-login-query></div>" };
		});
		mountAuthorizedLayout(loginChildren);
		await vi.waitFor(() => {
			expect(sockets).toHaveLength(2);
			const messages = messagesFor(sockets[1]);
			expect(messages.some(authenticatesUser)).toBe(true);
			expect(messages.some((message) => addsQuery(message, "invoices:list"))).toBe(true);
		});

		const loginMessages = messagesFor(sockets[1]);
		expect(loginMessages.findIndex(authenticatesUser)).toBeLessThan(
			loginMessages.findIndex((message) => addsQuery(message, "invoices:list")),
		);

		unsubscribeLogin?.();
		unsubscribeAfterClose();
		unsubscribeDuringClose();
		unsubscribePaused();
		unsubscribeInitial?.();
	});

	it("closes a nominal unpaused connection before a successful reload request", async () => {
		const initialQuery = makeFunctionReference<"query", Record<string, never>, unknown>(
			"products:list",
		);
		const lateQuery = makeFunctionReference<"query", Record<string, never>, unknown>(
			"crm:listClients",
		);
		let unsubscribeInitial: (() => void) | undefined;
		const children = createRawSnippet(() => {
			unsubscribeInitial = getConvexClient().onUpdate(initialQuery, {}, () => undefined);
			return { render: () => "<div data-protected-query></div>" };
		});
		const oldClient = mountAuthorizedLayout(children);
		const socket = sockets[0];
		await vi.waitFor(() => {
			expect(messagesFor(socket).some(authenticatesUser)).toBe(true);
			expect(messagesFor(socket).some((message) => addsQuery(message, "products:list"))).toBe(true);
		});

		const signOutResult: SignOutResult = { data: { success: true }, error: null };
		authHarness.signOut.mockResolvedValueOnce(signOutResult);
		expect(getConfiguredAuthClient().unchangedMethod).toBe(authHarness.unchangedMethod);
		await expect(getConfiguredAuthClient().signOut()).resolves.toBe(signOutResult);
		expect(socket.readyState).toBe(InMemoryWebSocket.CLOSED);
		expect(reloadHarness.events).toEqual(["close-request:0", "closed:0", "reload:/admin"]);

		const messageCount = records.length;
		const unsubscribeLate = oldClient.onUpdate(lateQuery, {}, () => undefined);
		await Promise.resolve();
		expect(records).toHaveLength(messageCount);
		unsubscribeLate();
		unsubscribeInitial?.();
	});

	it("keeps the closed client fail-safe if the full-page reload request fails", async () => {
		const oldClient = mountAuthorizedLayout();
		const socket = sockets[0];
		await vi.waitFor(() => expect(messagesFor(socket).some(authenticatesUser)).toBe(true));

		const reloadError = new Error("navigation unavailable");
		reloadHarness.reloadAdminRoot.mockImplementationOnce(() => {
			reloadHarness.events.push("reload:/admin");
			throw reloadError;
		});
		authHarness.signOut.mockResolvedValueOnce({ data: { success: true }, error: null });

		await expect(getConfiguredAuthClient().signOut()).rejects.toBe(reloadError);
		expect(socket.readyState).toBe(InMemoryWebSocket.CLOSED);
		expect(reloadHarness.events).toEqual(["close-request:0", "closed:0", "reload:/admin"]);
		expect(() => getConvexClient()).toThrow("Convex client not initialized");

		const messageCount = records.length;
		const lateQuery = makeFunctionReference<"query", Record<string, never>, unknown>(
			"crm:listClients",
		);
		const unsubscribe = oldClient.onUpdate(lateQuery, {}, () => undefined);
		await Promise.resolve();
		expect(records).toHaveLength(messageCount);
		unsubscribe();
	});

	it("does not close for rejected, failed, or error-result signOut", async () => {
		const client = mountAuthorizedLayout();
		const socket = sockets[0];
		await vi.waitFor(() => expect(messagesFor(socket).some(authenticatesUser)).toBe(true));

		const rejection = new Error("sign-out request failed");
		authHarness.signOut.mockRejectedValueOnce(rejection);
		await expect(getConfiguredAuthClient().signOut()).rejects.toBe(rejection);

		const failedResult: SignOutResult = { data: { success: false }, error: null };
		authHarness.signOut.mockResolvedValueOnce(failedResult);
		await expect(getConfiguredAuthClient().signOut()).resolves.toBe(failedResult);

		const errorResult: SignOutResult = {
			data: null,
			error: { message: "sign-out denied", status: 500, statusText: "Internal Server Error" },
		};
		authHarness.signOut.mockResolvedValueOnce(errorResult);
		await expect(getConfiguredAuthClient().signOut()).resolves.toBe(errorResult);

		expect(socket.readyState).toBe(InMemoryWebSocket.OPEN);
		expect(reloadHarness.events).toEqual([]);
		expect(reloadHarness.reloadAdminRoot).not.toHaveBeenCalled();

		const stillAuthenticatedQuery = makeFunctionReference<"query", Record<string, never>, unknown>(
			"invoices:list",
		);
		const unsubscribe = client.onUpdate(stillAuthenticatedQuery, {}, () => undefined);
		await vi.waitFor(() => {
			expect(messagesFor(socket).some((message) => addsQuery(message, "invoices:list"))).toBe(true);
		});
		unsubscribe();
	});
});

vi.mock("@jessepomeroy/admin/components/AdminLayout", () => ({
	default: (anchor: unknown, props: { children?: (anchor: unknown) => void }) =>
		props.children?.(anchor),
}));
vi.mock("@jessepomeroy/admin/components/AuthGuard", () => ({
	default: (anchor: unknown, props: { children?: (anchor: unknown) => void }) =>
		props.children?.(anchor),
}));
vi.mock("@jessepomeroy/admin/components/LoadingState", () => ({ default: () => undefined }));
