/**
 * Success Page Data Loader
 *
 * Fetches order details from Stripe to display shipping info and order summary.
 * This runs server-side, so we can safely use the Stripe secret key.
 *
 * Audit H30: we used to return customer PII (name, email, shipping address)
 * keyed only on the `session_id` URL param. Anyone who saw a session_id in a
 * log, referrer header, or over a shoulder could view those details. Now
 * we require an httpOnly binding cookie that the checkout endpoint sets at
 * session creation time — without the cookie match we return a minimal
 * "thank you" state with no PII.
 */

import { fail, redirect } from "@sveltejs/kit";
import type Stripe from "stripe";
import { api } from "$convex/api";
import { bindCheckoutSession, isCheckoutSessionOwner } from "$lib/server/checkoutBinding";
import { hasCheckoutSnapshotMarker } from "$lib/server/checkoutSnapshotConsumer";
import { getConvex } from "$lib/server/convexClient";
import { readWithin } from "$lib/server/readDeadline";
import { getStripe } from "$lib/server/stripeClient";
import { getWebhookSecret } from "$lib/server/webhookSecret";
import type { SavedOrder } from "./orderUpdates";

type Fulfillment = SavedOrder["fulfillment"] | "pending" | "unpaid";

/**
 * The stored order as the buyer may see it, or null until it can answer.
 * Call only after buyer verification; the snapshot itself is never exposed.
 */
async function readSavedOrder(sessionId: string): Promise<SavedOrder | null> {
	const order = await readWithin(
		getConvex().query(api.orders.resolvePaidDownloadOrder, {
			stripeSessionId: sessionId,
			webhookSecret: getWebhookSecret(),
		}),
	);
	// This projection also covers refunds still pending reconciliation.
	if (order?.refunded) return { fulfillment: "unavailable", downloadItems: [] };
	const snapshot = order?.checkoutSnapshot;
	if (snapshot?.catalogProvider !== "convex" || snapshot.items.length === 0) return null;
	const downloadItems = snapshot.items.flatMap((item, ordinal) =>
		item.productKind === "digital_download" ? [ordinal] : [],
	);
	if (downloadItems.length === 0) return { fulfillment: "physical", downloadItems };
	return {
		fulfillment: downloadItems.length === snapshot.items.length ? "digital" : "mixed",
		downloadItems,
	};
}

export async function load({ url, cookies }) {
	const stripe = getStripe();
	const sessionId = url.searchParams.get("session_id");
	const emailParam = url.searchParams.get("email")?.toLowerCase();

	// If no session ID, just show basic success page
	if (!sessionId) {
		return {
			orderDetails: null,
		};
	}

	// Audit H30 — two accepted proofs of ownership for this session:
	//   1. The cookie set at checkout creation (the buyer's own browser,
	//      within 1h of completing checkout).
	//   2. An `email` query param matching the Stripe customer email (the
	//      buyer clicking their confirmation email from any device).
	// Neither path → show the minimal "unverified" state with a pointer
	// to /orders lookup; no PII is returned.

	const cookieOwner = isCheckoutSessionOwner(cookies, sessionId);

	if (cookieOwner && emailParam) {
		throw redirect(303, `/checkout/success?session_id=${encodeURIComponent(sessionId)}`);
	}

	// Fetch the session early if the cookie didn't match; we need the
	// customer email to verify the email-match path. (When the cookie
	// matches we already know the caller is the buyer, so the fetch is
	// strictly for rendering order details.)
	let session: Stripe.Checkout.Session;
	try {
		session = await readWithin(
			stripe.checkout.sessions.retrieve(sessionId, {
				expand: ["line_items", "customer_details", "shipping_cost"],
			}),
		);
	} catch (err) {
		console.error("Error fetching order details:", err);
		return {
			orderDetails: null,
			error: "Could not load order details",
		};
	}

	if (!cookieOwner) {
		const sessionEmail = session.customer_details?.email?.toLowerCase();
		if (emailParam && sessionEmail && emailParam === sessionEmail) {
			bindCheckoutSession(cookies, sessionId);
			throw redirect(303, `/checkout/success?session_id=${encodeURIComponent(sessionId)}`);
		}
		if (!emailParam || !sessionEmail || emailParam !== sessionEmail) {
			return {
				orderDetails: null,
				unverified: true,
				sessionId,
			};
		}
	}

	const shippingDetails = session.collected_information?.shipping_details;
	let fulfillment: Fulfillment = "unpaid";
	let downloadItems: number[] = [];
	if (session.payment_status === "paid") {
		fulfillment = "pending";
		try {
			// Current Checkout metadata carries an opaque handle, not product flags.
			const saved = await readSavedOrder(session.id);
			if (saved) {
				({ fulfillment, downloadItems } = saved);
			} else if (
				!hasCheckoutSnapshotMarker(session.metadata) &&
				session.metadata?.isDigital !== "true" &&
				(shippingDetails?.address || session.metadata?.isDigital === "false")
			) {
				// Presentation-only compatibility for known historical physical orders.
				// Legacy metadata never supplies a digital item or download capability.
				fulfillment = "physical";
			}
		} catch {
			console.error("Could not load checkout fulfillment details");
		}
	}

	// Transform Stripe data into our format
	const orderDetails = {
		sessionId: session.id,
		customerEmail: session.customer_details?.email,
		amountTotal: session.amount_total ?? 0,
		amountTax: session.total_details?.amount_tax ?? 0,
		currency: session.currency,
		paymentStatus: session.payment_status,

		// Shipping information
		shippingAddress: shippingDetails?.address
			? {
					name: shippingDetails.name,
					line1: shippingDetails.address.line1,
					line2: shippingDetails.address.line2,
					city: shippingDetails.address.city,
					state: shippingDetails.address.state,
					postalCode: shippingDetails.address.postal_code,
					country: shippingDetails.address.country,
				}
			: null,

		// Line items (what they bought)
		items:
			session.line_items?.data.map((item) => ({
				description: item.description,
				quantity: item.quantity,
				// Shown before tax; the tax row and total carry it.
				amount: item.amount_total - (item.amount_tax ?? 0),
			})) || [],

		fulfillment,
		downloadItems,
	};

	return {
		orderDetails,
	};
}

export const actions = {
	// The open page repeats this while a paid order is still being saved. It needs
	// the same cookie as the details above and answers without calling Stripe.
	fulfillment: async ({ request, cookies }) => {
		const sessionId = String((await request.formData()).get("session_id") ?? "");
		if (!isCheckoutSessionOwner(cookies, sessionId)) return fail(403);
		try {
			return await readSavedOrder(sessionId);
		} catch {
			console.error("Could not load checkout fulfillment details");
			return fail(503);
		}
	},
	verify: async ({ request, cookies }) => {
		const formData = await request.formData();
		const sessionId = String(formData.get("session_id") ?? "");
		const email = String(formData.get("email") ?? "")
			.trim()
			.toLowerCase();

		if (!sessionId || !email) {
			return fail(400, {
				verifyError: "enter the email used at checkout.",
				sessionId,
			});
		}

		let session: Stripe.Checkout.Session;
		try {
			session = await getStripe().checkout.sessions.retrieve(sessionId);
		} catch (err) {
			console.error("Error verifying checkout session:", err);
			return fail(400, {
				verifyError: "we couldn't verify that order.",
				sessionId,
			});
		}

		const sessionEmail = session.customer_details?.email?.toLowerCase();
		if (!sessionEmail || sessionEmail !== email) {
			return fail(403, {
				verifyError: "that email doesn't match this order.",
				sessionId,
			});
		}

		bindCheckoutSession(cookies, sessionId);
		throw redirect(303, `/checkout/success?session_id=${encodeURIComponent(sessionId)}`);
	},
};
