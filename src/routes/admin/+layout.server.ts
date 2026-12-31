import { getTenantAdminLayoutData, type TenantAdminLayoutData } from "@jessepomeroy/admin/core";
import { isHttpError } from "@sveltejs/kit";
import { env } from "$env/dynamic/private";
import { requireAuthWithIdentity } from "$lib/server/adminAuth";
import { confirmAdminLogin } from "$lib/server/adminLoginConfirmation";
import { readWithin } from "$lib/server/readDeadline";
import { getSiteAdminAccess } from "$lib/server/siteAdminAuthorization";

type HostAdminLayoutData = TenantAdminLayoutData & {
	galleryWorkerUrl?: string;
	/**
	 * The Convex login token, present only when this request confirmed both the
	 * stored session and the site membership with it. The page can then open and
	 * sign in to Convex without asking again.
	 */
	confirmedLoginToken?: string;
};

function layoutData(session: Parameters<typeof getTenantAdminLayoutData>[0]): HostAdminLayoutData {
	return {
		...getTenantAdminLayoutData(session),
		// Browser uploads must use the same nonsecret endpoint as server handlers.
		galleryWorkerUrl: env.GALLERY_WORKER_URL,
	};
}

/**
 * Server-side auth gate for /admin/**. Browser-side `<AuthGuard>` controls
 * rendering, while this loader independently validates the Better Auth
 * session before it reads or returns admin data.
 *
 * We don't redirect to a login URL — there isn't a dedicated /login route
 * in this app; the AuthGuard component renders `<LoginPage>` inline when
 * it sees no session. So on validation failure, we return an
 * `adminSession.status` of `unauthenticated`. The client-side AuthGuard
 * handles the login flow; child +page.server.ts loaders read the normalized
 * session state and skip their Convex fetches when it is not authorized.
 *
 * A session check that gets no answer proves nothing about the session. It ends
 * in a retryable 503, never in the signed-out or unauthorized state.
 */
export async function load({ cookies, fetch }): Promise<HostAdminLayoutData> {
	const confirmedToken = await confirmAdminLogin({ cookies, fetch });
	let session: Awaited<ReturnType<typeof requireAuthWithIdentity>>;
	try {
		session = await readWithin(requireAuthWithIdentity(cookies));
	} catch (cause) {
		if (isHttpError(cause, 503)) throw cause;
		return layoutData({ status: "unauthenticated" });
	}

	if (!session.identity.email) {
		return layoutData({ status: "unauthenticated" });
	}

	// Two calls. The first is a write that changes nothing once access is claimed.
	const access = await readWithin(
		getSiteAdminAccess(session.token, session.identity.email),
		15_000,
	);
	if (!access?.authorized || !("enabledFeatures" in access)) {
		return layoutData({
			status: "unauthorized",
			email: session.identity.email,
		});
	}

	const authorized = layoutData({
		status: "authorized",
		email: session.identity.email,
		tier: access.tier,
		enabledFeatures: access.enabledFeatures,
		isCreator: true,
	});
	// Both checks above must have used the token that Better Auth just gave.
	return confirmedToken && confirmedToken === session.token
		? { ...authorized, confirmedLoginToken: confirmedToken }
		: authorized;
}
