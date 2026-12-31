import type { RequestEvent } from "@sveltejs/kit";

const SESSION_COOKIE = "better-auth.session_token";
const CONFIRMATION_LIMIT_MS = 3_000;

/**
 * Asks Better Auth for a new login token, which it gives only for a session that
 * is still stored. This is the request the browser would make next, so making it
 * here saves the round trips. SvelteKit sends the visitor's cookies along and
 * passes the renewed token cookie on to the other loaders and to the browser.
 *
 * `disableRefresh` leaves extending the session to the browser's own session
 * check. It happens once a day and must reach the browser to be of any use.
 *
 * No token proves nothing: the browser then checks the login itself, as it does
 * for a signed-out visitor, and nothing here ends a session.
 */
export async function confirmAdminLogin({
	cookies,
	fetch,
}: Pick<RequestEvent, "cookies" | "fetch">): Promise<string | undefined> {
	try {
		if (!cookies.getAll().some(({ name }) => name.endsWith(SESSION_COOKIE))) return;
		const response = await fetch("/api/auth/convex/token?disableRefresh=true", {
			signal: AbortSignal.timeout(CONFIRMATION_LIMIT_MS),
		});
		if (!response.ok) return;
		const body: unknown = await response.json();
		if (body && typeof body === "object" && "token" in body && typeof body.token === "string") {
			return body.token || undefined;
		}
	} catch {
		// A slow or failing login service must not keep the admin from opening.
	}
}
