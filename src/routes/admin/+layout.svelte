<script lang="ts">
import AdminLayout from "./AdminSections.svelte";
import AuthGuard from "@jessepomeroy/admin/components/AuthGuard";
import LoadingState from "@jessepomeroy/admin/components/LoadingState";
import { isTenantAdminServerAuthorized, setAdminConfig, shouldHoldAdminShellForServerSession, shouldRefreshAdminServerSession } from "@jessepomeroy/admin/core";
import { closeConvex, setupAuth, setupConvex, useAuth } from "convex-svelte";
import { onDestroy, untrack } from "svelte";
import { browser } from "$app/environment";
import { invalidateAll } from "$app/navigation";
import { PUBLIC_CONVEX_URL } from "$env/static/public";
import { authClient } from "$lib/auth/client";
import { ADMIN_CONVEX_OPTIONS } from "$lib/adminConvexConnection";
import { reloadAdminPage, reloadAdminRoot } from "$lib/adminFullPageReload";
import { createLoginRenewal } from "$lib/adminLoginRenewal";
import { adminConfig } from "$lib/config/admin";

// Long enough for a slow phone connection, short enough not to look frozen.
const SIGN_IN_TIMEOUT_MS = 15_000;
// A token request that hangs this long is given up and asked again.
const TOKEN_REQUEST_TIMEOUT_MS = 30_000;

let { data, children } = $props();

let clientSessionPending = $state(Boolean(authClient));
let clientSessionEmail = $state<string | null>(null);
let recoveryStatus = $state<"idle" | "refreshing" | "settled">("idle");
let recoveryError = $state("");
let signOutPending = $state(false);
let recoveryGeneration = 0;
onDestroy(() => {
	recoveryGeneration += 1;
});

// The server confirmed this session a moment ago. Let that stand as the first
// answer, so the page need not stay closed until the browser has asked too. The
// browser still asks at once, and its answer replaces this one: "signed out" or
// another account closes the page. Only the email is ever read from a session here.
untrack(() => {
	if (!data.confirmedLoginToken || data.adminSession?.status !== "authorized") return;
	authClient.hydrateSession({
		user: { email: data.adminSession.email },
	} as Parameters<typeof authClient.hydrateSession>[0]);
});

if (authClient) {
	const sessionStore = authClient.useSession();
	const unsubscribe = sessionStore.subscribe((val) => {
		const email = val?.data?.user?.email ?? null;
		if (email !== clientSessionEmail) {
			recoveryGeneration += 1;
			recoveryStatus = "idle";
			recoveryError = "";
			signOutPending = false;
		}
		clientSessionEmail = email;
		clientSessionPending = val?.isPending ?? false;
	});
	onDestroy(unsubscribe);
}

function signOutSucceeded(result: unknown) {
	if (!result || typeof result !== "object") return false;
	if ("error" in result && result.error !== null) return false;

	const payload = "data" in result ? result.data : result;
	return (
		payload !== null &&
		typeof payload === "object" &&
		"success" in payload &&
		payload.success === true
	);
}

const signOut: typeof authClient.signOut = async (...args) => {
	const result = await authClient.signOut(...args);
	if (!signOutSucceeded(result)) return result;

	// `clearAuth()` cannot send Authenticate(None) while Convex 1.42 pauses
	// its socket for a token fetch. Closing the app-scoped client is the
	// definitive boundary: it stops auth work and awaits socket termination.
	await closeConvex();

	// Use browser navigation, not SvelteKit invalidation. The new document
	// revalidates the cookie and creates a fresh singleton for a later login.
	reloadAdminRoot();
	return result;
};

// Better Auth exposes a Proxy-backed client. Proxy only signOut so all other
// methods, plugin fields, call signatures, and lazy initialization stay intact.
const adminAuthClient = new Proxy(authClient, {
	get(target, property, receiver) {
		if (property === "signOut") return signOut;
		return Reflect.get(target, property, receiver);
	},
});

// The server's answer is only for the account it checked. After another account
// signs in from a second tab, hold the page and check again.
let checkedEmail = $derived(
	data.adminSession?.status === "authorized" ? data.adminSession.email : null,
);
let serverSessionAuthorized = $derived(
	isTenantAdminServerAuthorized(data.adminSession) &&
		(clientSessionEmail === null || clientSessionEmail === checkedEmail),
);
let shouldRecoverServerSession = $derived(
	shouldRefreshAdminServerSession({
		hasBrowser: browser,
		hasAuthClient: Boolean(authClient),
		sessionPending: clientSessionPending,
		sessionEmail: clientSessionEmail,
		serverAuthorized: serverSessionAuthorized,
		refreshAttempted: recoveryStatus !== "idle",
		refreshInFlight: recoveryStatus === "refreshing",
	}),
);
let shouldHoldAdminShell = $derived(
	shouldHoldAdminShellForServerSession({
		hasAuthClient: Boolean(authClient),
		sessionPending: clientSessionPending,
		sessionEmail: clientSessionEmail,
		serverAuthorized: serverSessionAuthorized,
	}),
);

async function refreshServerSession() {
	if (recoveryStatus === "refreshing" || signOutPending) return;
	const generation = ++recoveryGeneration;
	recoveryStatus = "refreshing";
	recoveryError = "";
	try {
		await invalidateAll();
	} catch {
		if (generation === recoveryGeneration) {
			recoveryError = "could not refresh your session. please try again.";
		}
	} finally {
		// A changed browser identity or unmount invalidates this completion.
		if (generation === recoveryGeneration) recoveryStatus = "settled";
	}
}

$effect(() => {
	if (shouldRecoverServerSession) {
		untrack(() => { void refreshServerSession(); });
	}
});

async function signOutOfRecovery() {
	if (signOutPending) return;
	const generation = recoveryGeneration;
	signOutPending = true;
	recoveryError = "";
	try {
		const result = await signOut();
		if (generation === recoveryGeneration && !signOutSucceeded(result)) {
			recoveryError = "could not sign out. please try again.";
		}
	} catch {
		if (generation === recoveryGeneration) {
			recoveryError = "could not sign out. please try again.";
		}
	} finally {
		if (generation === recoveryGeneration) signOutPending = false;
	}
}

// Authenticate the browser Convex WebSocket without re-introducing the
// `createSvelteAuthClient` pause bug.
//
// Background: `createSvelteAuthClient` subscribes to
// `authClient.useSession()` and feeds its output to `setupAuth`. On
// SvelteKit client-side nav, that subscription emits a transient
// `{data: null}` which the adapter races against a fixed 150ms timer;
// if the session re-settles past that window, the adapter calls
// `clearAuth()` and the WebSocket stays paused until a full reload.
//
// The fix here: call the lower-level `setupAuth` primitive directly,
// driven by `data.adminSession.status` from `+layout.server.ts` instead
// of the flickery session subscription. That load checks the cookie when
// the admin is opened or reloaded and on `invalidateAll()`. SvelteKit
// keeps its result while moving between admin pages, so the value stays
// stable across SPA nav (no transient nulls). It is not a fresh check on
// each page: the Convex functions that read or change admin data check
// their own caller. `fetchAccessToken` asks Better Auth to mint a fresh
// short-lived Convex JWT from the longer-lived session whenever Convex
// refreshes its token.
//
// Transient null client-session emissions do not affect Convex auth. A
// successful explicit sign-out closes this app-scoped client and reloads the
// document instead of trying to change auth on the existing connection.
//
// With this wiring, authed `useQuery(...)` calls (kanban, crm,
// quotes, etc.) work over the reactive WebSocket again. Mutations
// continue through the `/api/admin/mutation` HTTP proxy — the
// duplication is intentional belt-and-suspenders, and keeps the
// mutation path cookie-only for defence-in-depth.
const loginRenewal = createLoginRenewal(() =>
	authClient.convex.token({ fetchOptions: { timeout: TOKEN_REQUEST_TIMEOUT_MS } }),
);
// The token that came with the server's answer serves one sign-in, the one that
// answer allows. Every renewal and every later sign-in asks Better Auth again.
let usedLoginToken: string | undefined;
function takeConfirmedToken() {
	// Untracked: `setupAuth` calls this in an effect, which must not run again
	// when a later check of the session brings a newer token.
	const token = untrack(() => data.confirmedLoginToken);
	if (!token || token === usedLoginToken) return;
	usedLoginToken = token;
	return token;
}
// True only while the page waits for its very first token, never during a renewal.
let awaitingFirstToken = $state(false);
let hadFirstToken = false;
async function fetchAccessToken({ forceRefreshToken }: { forceRefreshToken: boolean }) {
	const confirmed = forceRefreshToken ? undefined : takeConfirmedToken();
	if (!confirmed && !hadFirstToken) awaitingFirstToken = true;
	const token = confirmed ?? (await loginRenewal.fetchAccessToken());
	// Convex asks once more, at once, when its first request brings no token.
	if (token || forceRefreshToken) {
		hadFirstToken = true;
		awaitingFirstToken = false;
	}
	return token;
}
const convexClient = setupConvex(PUBLIC_CONVEX_URL, ADMIN_CONVEX_OPTIONS);
setupAuth(
	() => ({
		// Check the session first. Reading recoveryStatus once authorized would
		// restart setupAuth when the refresh settles and waste a token request.
		isLoading: !serverSessionAuthorized && recoveryStatus === "refreshing",
		isAuthenticated: serverSessionAuthorized,
		fetchAccessToken,
	}),
	{ initialState: { isAuthenticated: untrack(() => serverSessionAuthorized) } },
);
// Stop asking when access ends and when the admin is left.
$effect(() => {
	if (serverSessionAuthorized) return loginRenewal.stop;
});
const convexAuth = useAuth();
let shouldRecoverConvexAuth = $derived(
	serverSessionAuthorized && !convexAuth.isLoading && !convexAuth.isAuthenticated,
);

// Svelte runs a new page's effects before this layout's. If a page mounted in
// the same update that authorizes the session, its queries would leave before
// setupAuth pauses the socket, and Convex would refuse them. Hold the page for
// that one update. This effect must stay below setupAuth so it runs second.
let convexAuthStarted = $state(untrack(() => serverSessionAuthorized));
$effect(() => {
	convexAuthStarted = serverSessionAuthorized;
});

// hasEverConnected turns true when the socket first opens. Neither a dropped
// connection nor a token renewal resets it or the wait for the first token, so
// the timeout below applies to the first sign-in only, not to a page in use.
let convexConnected = $state(convexClient.connectionState().hasEverConnected);
onDestroy(
	convexClient.subscribeToConnectionState((connection) => {
		convexConnected = connection.hasEverConnected;
	}),
);

let signingIn = $derived(
	clientSessionPending ||
		(shouldHoldAdminShell && recoveryStatus !== "settled") ||
		(serverSessionAuthorized && (convexAuth.isLoading || awaitingFirstToken || !convexConnected)),
);
let signInTimedOut = $state(false);
$effect(() => {
	if (!signingIn) return;
	const timer = setTimeout(() => {
		signInTimedOut = true;
	}, SIGN_IN_TIMEOUT_MS);
	return () => {
		clearTimeout(timer);
		signInTimedOut = false;
	};
});

setAdminConfig({
	...adminConfig,
	get galleryWorkerUrl() {
		return data.galleryWorkerUrl;
	},
	authClient: adminAuthClient,
});
</script>

{#snippet sessionRecovery(retry: () => void)}
	<div class="admin-session-recovery" data-admin>
		<h1>admin access unavailable</h1>
		<p>{data.adminSession?.status === "unauthorized"
			? "this account is not authorized to access this admin panel."
			: "we could not verify your session. retry or sign out to sign in again."}</p>
		{#if recoveryError}<p role="alert">{recoveryError}</p>{/if}
		<button type="button" onclick={retry} disabled={signOutPending}>retry</button>
		<button type="button" onclick={signOutOfRecovery} disabled={signOutPending}>{signOutPending ? "signing out…" : "sign out"}</button>
	</div>
{/snippet}

{#if signInTimedOut}
	{@render sessionRecovery(reloadAdminPage)}
{:else}
	<AuthGuard>
		{#if shouldHoldAdminShell && recoveryStatus === "settled"}
			{@render sessionRecovery(refreshServerSession)}
		{:else if shouldHoldAdminShell || !convexAuthStarted}
			<div class="admin-session-loading" data-admin>
				<LoadingState />
			</div>
		{:else if shouldRecoverConvexAuth}
			<div class="admin-session-recovery" data-admin>
				<p>your session expired.</p>
				<button type="button" onclick={reloadAdminRoot}>sign in again</button>
			</div>
		{:else}
			<AdminLayout {data}>
				{@render children()}
			</AdminLayout>
		{/if}
	</AuthGuard>
{/if}

<style>
	.admin-session-loading {
		min-height: 100vh;
		display: flex;
		align-items: center;
		justify-content: center;
		background: var(--admin-bg);
	}

	.admin-session-recovery {
		min-height: 100vh;
		display: grid;
		place-content: center;
		gap: 12px;
		padding: 24px;
		text-align: center;
		background: var(--admin-bg);
		color: var(--admin-text);
	}

	.admin-session-recovery button {
		padding: 10px 18px;
		border: 1px solid var(--admin-border-strong);
		border-radius: 6px;
		background: var(--admin-surface);
		color: inherit;
		cursor: pointer;
	}

	.admin-session-recovery button:disabled {
		opacity: 0.6;
		cursor: wait;
	}
</style>
