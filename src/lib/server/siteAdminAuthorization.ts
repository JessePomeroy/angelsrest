import { adminFeatureForPath } from "@jessepomeroy/admin/client-integration";
import { api } from "$convex/api";
import { adminConfig } from "$lib/config/admin";
import { adminAuth } from "$lib/server/adminAuth";
import { createAuthenticatedConvexClient } from "$lib/server/convexClient";

async function querySiteAdminAccess(
	client: ReturnType<typeof createAuthenticatedConvexClient>,
	email: string,
	beforeMembershipRead?: () => void,
) {
	await client.mutation(api.adminAuth.claimAdminAccess, {
		siteUrl: adminConfig.siteUrl,
	});
	beforeMembershipRead?.();
	return await client.query(api.adminAuth.checkAdminAccess, {
		email,
		siteUrl: adminConfig.siteUrl,
	});
}

/**
 * Resolve stored site membership for an already validated Better Auth session.
 * A fresh client keeps request auth isolated from every other server request.
 */
export async function getSiteAdminAccess(token: string, email: string) {
	if (!token || !email) return null;

	try {
		const client = createAuthenticatedConvexClient(token);
		return await querySiteAdminAccess(client, email);
	} catch {
		return null;
	}
}

/**
 * Authorize one admin request and return its token for per-request Convex authority.
 * Identity validity alone is insufficient without stored site membership.
 */
export async function authorizeSiteAdminRequest(
	request: Request,
	beforeMembershipRead?: () => void,
) {
	try {
		const token = await adminAuth.getTokenFromRequest(request);
		if (!token) return null;

		const client = createAuthenticatedConvexClient(token);

		const identity = await client.query(api.adminAuth.whoami, {});
		if (!identity?.email) return null;

		const access = await querySiteAdminAccess(client, identity.email, beforeMembershipRead);
		if (!access.authorized || !("enabledFeatures" in access)) return null;
		const feature = adminFeatureForPath(new URL(request.url).pathname);
		if (feature && !access.enabledFeatures?.includes(feature)) return null;
		return { convexToken: token };
	} catch {
		return null;
	}
}

const THUMBNAIL_PATH = "/api/admin/galleries/image";

/** How long a thumbnail waits for a shared check before it runs its own. */
const SHARED_CHECK_LIMIT_MS = 5_000;

/** Running checks that another thumbnail with the same session token can still join. */
const joinableChecks = new Map<string, Promise<boolean>>();

/**
 * Opening a delivery gallery requests hundreds of thumbnails at once. Those with
 * the same session token wait for one running check instead of each repeating it.
 *
 * A check stops being joinable just before it reads the membership, so every
 * answer is read after the thumbnail arrived and a revoked admin is refused as
 * soon as without sharing. Only "authorized" is shared: after a denial, an error
 * or a stall, each waiting thumbnail runs its own check.
 *
 * The token alone identifies a check because one path has one required feature.
 */
async function verifyThumbnailRequest(request: Request): Promise<boolean> {
	const token = await adminAuth.getTokenFromRequest(request);
	if (!token) return false;

	const running = joinableChecks.get(token);
	if (running) return (await running) || (await authorizeSiteAdminRequest(request)) !== null;

	const { promise: shared, resolve: share } = Promise.withResolvers<boolean>();
	const stopJoining = () => {
		if (joinableChecks.get(token) === shared) joinableChecks.delete(token);
	};
	const limit = setTimeout(() => {
		stopJoining();
		share(false);
	}, SHARED_CHECK_LIMIT_MS);
	joinableChecks.set(token, shared);

	const authorized = (await authorizeSiteAdminRequest(request, stopJoining)) !== null;
	clearTimeout(limit);
	stopJoining();
	share(authorized);
	return authorized;
}

/** Authorize shared admin handlers against a valid session and site membership. */
export async function verifySiteAdminRequest(request: Request): Promise<boolean> {
	if (request.method === "GET" && new URL(request.url).pathname === THUMBNAIL_PATH) {
		return verifyThumbnailRequest(request);
	}
	return (await authorizeSiteAdminRequest(request)) !== null;
}

/** Recheck stored owner membership before minting an expanded upload session. */
export async function resolveGalleryUploadPolicy(request: Request) {
	const token = await adminAuth.getTokenFromRequest(request);
	if (!token) return "media" as const;
	return createAuthenticatedConvexClient(token).query(api.galleries.getUploadPolicy, {
		siteUrl: adminConfig.siteUrl,
	});
}
