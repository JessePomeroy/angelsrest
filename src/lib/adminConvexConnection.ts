import { initConvex } from "convex-svelte/sveltekit";
import { PUBLIC_CONVEX_URL } from "$env/static/public";

/**
 * Better Auth makes a new token for every request, so the first one is good for
 * its full 15 minutes. `initialAuthTokenReuse` renews it just before it ends.
 * Without it Convex asks for a second token at once, and if both carry the same
 * second it never plans a renewal and drops the connection when the token ends.
 */
export const ADMIN_CONVEX_OPTIONS = { initialAuthTokenReuse: true };

/**
 * Connects to Convex before the admin layout exists. Connecting takes three
 * round trips and carries no login and no data, so it can run while the server
 * is still checking the login. The layout's `setupConvex` takes over this client.
 */
export function connectAdminConvexEarly() {
	initConvex(PUBLIC_CONVEX_URL, ADMIN_CONVEX_OPTIONS);
}
