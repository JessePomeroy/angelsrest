import { error } from "@sveltejs/kit";
import { api } from "$convex/api";
import { getConvex } from "$lib/server/convexClient";
import { readWithin } from "$lib/server/readDeadline";
import type { PageServerLoad } from "./$types";
import { createPortalPageData } from "./portalPageData.server";

const convex = getConvex();

export const load = (async ({ params }) => {
	const { token } = params;

	const result = await readWithin(convex.query(api.portal.getPublicByToken, { token }));

	if (!result) {
		throw error(404, "This link is not valid or has expired.");
	}

	if (result.expired) {
		// 410 Gone is the correct status for a resource that was once valid
		// and is now permanently unavailable.
		throw error(
			410,
			result.reason === "used" ? "This link has already been used." : "This link has expired.",
		);
	}

	// Get the platform client name for display
	let businessName = result.token.siteUrl;
	try {
		const tierResult = await readWithin(
			convex.query(api.platform.checkTier, { siteUrl: result.token.siteUrl }),
		);
		if (tierResult.siteName) {
			businessName = tierResult.siteName;
		}
	} catch {
		// Fallback to siteUrl
	}

	if (result.token.type === "gallery") {
		throw error(404, "Gallery links must be opened through the delivery gallery.");
	}

	return createPortalPageData(token, businessName, result);
}) satisfies PageServerLoad;
