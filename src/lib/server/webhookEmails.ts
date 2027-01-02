/**
 * Email helpers for the Stripe webhook.
 *
 * Extracted from the webhook handler to keep the endpoint file focused on
 * orchestration. Every function receives its dependencies (Resend instance,
 * etc.) as parameters so the webhook can pass in the same singletons it
 * already creates.
 */

import type { Resend } from "resend";
import type Stripe from "stripe";
import type { Doc } from "$convex/dataModel";
import { env } from "$env/dynamic/private";
import { ADMIN_EMAIL } from "$lib/config/site";
import {
	type CommerceEmailItem,
	renderCustomerCommerceEmailHtml,
	renderOwnerCommerceEmailHtml,
} from "$lib/server/commerceEmailHtml";
import { resolveCommerceEmailIdentity } from "$lib/server/commerceEmailIdentity.server";
import {
	ANGELS_REST_COMMERCE_PROFILE,
	type CommerceNotificationProfile,
	isHubSite,
} from "$lib/server/commerceTenant";
import { logStructured } from "$lib/server/logger";
import type { LumaPrintsReconciliationClass } from "$lib/server/lumaprints";
import { RECEIPT_PAPER_TEXTURE_PUBLIC_URL } from "$lib/server/receiptPaperTexture";
import { formatCents } from "$lib/utils/format";
import { parseCanonicalOrderNumber } from "../../../packages/crm-api/convex/helpers/numbering";

/** Shipping details extracted from `session.collected_information`. */
export type ShippingDetails =
	Stripe.Checkout.Session.CollectedInformation.ShippingDetails | null | undefined;

/** The fields used by fulfillment mail; full Stripe sessions are not required. */
export type OrderEmailSession = Pick<
	Stripe.Checkout.Session,
	"id" | "metadata" | "payment_intent" | "amount_total" | "payment_status"
> & {
	customer_details: Pick<
		NonNullable<Stripe.Checkout.Session["customer_details"]>,
		"name" | "email"
	> | null;
	/** Sales tax included in `amount_total`: Stripe's figure, or the stored order's on recovery. */
	total_details?: { amount_tax: number } | null;
};
export type OrderEmailLineItem = Pick<
	Stripe.LineItem,
	"description" | "quantity" | "amount_total"
> & {
	amount_subtotal?: number;
	/** Sales tax included in `amount_total`. Absent on items rebuilt from a stored order's pre-tax prices. */
	amount_tax?: number;
	price?: { unit_amount: number | null } | null;
};

function commerceOrigin(profile: CommerceNotificationProfile) {
	return profile.siteUrl.startsWith("http") ? profile.siteUrl : `https://${profile.siteUrl}`;
}

function commerceEmailBrand(profile: CommerceNotificationProfile) {
	const homeUrl = commerceOrigin(profile);
	return {
		siteName: profile.siteName,
		homeUrl,
		receiptTextureUrl: RECEIPT_PAPER_TEXTURE_PUBLIC_URL,
	};
}

/** The email service may well accept the same request a moment later. */
export class TemporaryEmailError extends Error {}

function requireCommerceEmailAccepted(
	result: {
		data?: { id?: string } | null;
		error?: { message?: string; name?: string; statusCode?: number | null } | null;
	},
	failureMessage: string,
) {
	if (result.error) {
		const { message, name, statusCode } = result.error;
		// No status means no answer arrived. A used-up quota is also a 429, but lasts for hours.
		const temporary =
			statusCode === null ||
			name === "rate_limit_exceeded" ||
			(statusCode !== undefined && statusCode >= 500);
		throw new (temporary ? TemporaryEmailError : Error)(message || failureMessage);
	}
	if (!result.data?.id) {
		throw new Error(`${failureMessage}: provider returned no delivery id`);
	}
}

/** Notify a customer after the hub atomically claims a LumaPrints shipment. */
export async function sendCustomerShipmentNotification(
	resend: Resend,
	{
		customerEmail,
		orderNumber,
		lumaprintsOrderNumber,
		lumaprintsConnectionRef,
		trackingNumber,
		carrier,
		notificationProfile = ANGELS_REST_COMMERCE_PROFILE,
	}: {
		customerEmail: string;
		orderNumber: string;
		lumaprintsOrderNumber: string;
		lumaprintsConnectionRef?: string;
		trackingNumber?: string;
		carrier?: string;
		notificationProfile?: CommerceNotificationProfile;
	},
) {
	const identity = resolveCommerceEmailIdentity(notificationProfile, "");
	const tracking = trackingNumber
		? `Tracking${carrier ? ` (${carrier})` : ""}: ${trackingNumber}`
		: "Tracking details should update soon.";
	const statusUrl = `${commerceOrigin(notificationProfile)}/orders?order=${encodeURIComponent(orderNumber)}`;
	const html = renderCustomerCommerceEmailHtml({
		kind: "shipment",
		brand: commerceEmailBrand(notificationProfile),
		orderNumber,
		...(trackingNumber ? { trackingNumber } : {}),
		...(carrier ? { carrier } : {}),
		statusUrl,
	});
	const result = await resend.emails.send(
		{
			...identity.headers,
			to: [customerEmail],
			subject: `Order ${orderNumber} has shipped - ${notificationProfile.siteName}`,
			text: `Your ${notificationProfile.siteName} order ${orderNumber} has shipped.\n\n${tracking}\n\nView order status: ${statusUrl}`,
			html,
		},
		{
			// Keep legacy keys stable while independent accounts receive their own namespace.
			idempotencyKey:
				lumaprintsConnectionRef === undefined
					? `shipment-email:${lumaprintsOrderNumber}`
					: `shipment-email:${lumaprintsConnectionRef}:${lumaprintsOrderNumber}`,
		},
	);
	requireCommerceEmailAccepted(result, "Shipment email delivery failed");
}

/** Format shipping address for emails */
function formatShippingAddress(shippingDetails: ShippingDetails): string {
	if (!shippingDetails?.address) return "No shipping address";
	const { name, address } = shippingDetails;
	return [
		name,
		address.line1,
		address.line2,
		`${address.city}, ${address.state} ${address.postal_code}`,
		address.country,
	]
		.filter(Boolean)
		.join("\n");
}

/** Format line items for emails */
export function formatLineItems(lineItems: OrderEmailLineItem[]): string {
	return lineItems
		.map((item) => {
			const emailItem = commerceEmailItem(item);
			return `• ${emailItem.description} (${emailItem.quantity} × ${emailItem.unitPrice}) — ${emailItem.total}`;
		})
		.join("\n");
}

function lineItemQuantity(item: OrderEmailLineItem) {
	return typeof item.quantity === "number" &&
		Number.isSafeInteger(item.quantity) &&
		item.quantity > 0
		? item.quantity
		: 1;
}

function lineItemUnitAmount(item: OrderEmailLineItem, quantity: number) {
	if (
		typeof item.price?.unit_amount === "number" &&
		Number.isSafeInteger(item.price.unit_amount) &&
		item.price.unit_amount >= 0
	) {
		return item.price.unit_amount;
	}

	const lineSubtotal =
		typeof item.amount_subtotal === "number" && item.amount_subtotal >= 0
			? item.amount_subtotal
			: item.amount_total;
	return Math.round(lineSubtotal / quantity);
}

function commerceEmailItem(item: OrderEmailLineItem): CommerceEmailItem {
	const quantity = lineItemQuantity(item);
	return {
		description: item.description ?? "Item",
		quantity: String(quantity),
		unitPrice: formatCents(lineItemUnitAmount(item, quantity)),
		total: formatCents(item.amount_total - (item.amount_tax ?? 0)),
	};
}

/** Sales tax across the order, or undefined when none was charged. */
function formatSalesTax(session: OrderEmailSession) {
	const taxCents = session.total_details?.amount_tax ?? 0;
	return taxCents > 0 ? formatCents(taxCents) : undefined;
}

// ─── Failure Alerting ────────────────────────────────────────────────────────

/** Send an alert email when a critical webhook operation fails */
export async function sendFailureAlert(
	resend: Resend,
	eventType: string,
	sessionId: string,
	errorMessage: string,
) {
	try {
		const html = renderOwnerCommerceEmailHtml({
			kind: "webhook_failure",
			brand: commerceEmailBrand(ANGELS_REST_COMMERCE_PROFILE),
			eventType,
			sessionId,
			errorMessage,
			stripeUrl: "https://dashboard.stripe.com",
		});
		const result = await resend.emails.send({
			from: "Angel's Rest Alerts <orders@angelsrest.online>",
			to: [env.NOTIFICATION_EMAIL || ADMIN_EMAIL],
			subject: `Webhook failure: ${eventType}`,
			text: `A critical webhook operation failed. Stripe will retry automatically.

Event: ${eventType}
Session: ${sessionId}
Error: ${errorMessage}

Action required:
- Check Stripe dashboard for the payment: https://dashboard.stripe.com
- If retries exhaust, manually fulfill the order
- Check server logs for full stack trace`,
			html,
		});
		requireCommerceEmailAccepted(result, "Webhook failure alert delivery failed");
	} catch (emailErr) {
		// Alert email itself failed — log but don't throw (we're already in error handling)
		logStructured({
			event: "email.failure_alert.failed",
			level: "error",
			stage: "email_admin",
			sessionId,
			error: emailErr,
			meta: { eventType },
		});
	}
}

const RECONCILIATION_CLASS_COPY: Record<LumaPrintsReconciliationClass, string> = {
	provider_rejected: "Provider rejected the reconciliation request",
	response_contract: "Provider response did not match the expected contract",
	ambiguous_result: "Provider returned more than one matching result",
	client_error: "Reconciliation request could not be completed",
};

function canonicalOrderReference(orderNumber: string) {
	return parseCanonicalOrderNumber(orderNumber) === null ? "unknown" : orderNumber;
}

/** Send the one-time operator alert for a durable reconciliation block. */
export async function sendPrintReconciliationBlockedAlert(
	resend: Resend,
	{
		orderNumber,
		externalId,
		reconciliationClass,
		escalationReason,
		notificationProfile = ANGELS_REST_COMMERCE_PROFILE,
	}: {
		orderNumber: string;
		externalId: string;
		reconciliationClass: LumaPrintsReconciliationClass;
		escalationReason?:
			| "transport"
			| "rate_or_server"
			| "resource_bound"
			| "client_exception"
			| "result_not_observed";
		notificationProfile?: CommerceNotificationProfile;
	},
) {
	const identity = resolveCommerceEmailIdentity(notificationProfile, " Alerts");
	const orderReference = canonicalOrderReference(orderNumber);
	const escalationCopy = {
		transport: "Repeated provider lookups failed at the transport boundary",
		rate_or_server: "Repeated provider lookups were rate-limited or unavailable",
		resource_bound: "Repeated provider lookups exceeded a bounded resource limit",
		client_exception: "Repeated provider lookups ended in an unclassified client exception",
		result_not_observed: "Repeated provider lookups remained inconclusive",
	} as const;
	const classification =
		escalationReason === undefined
			? RECONCILIATION_CLASS_COPY[reconciliationClass]
			: escalationCopy[escalationReason];
	const html = renderOwnerCommerceEmailHtml({
		kind: "reconciliation_blocked",
		brand: commerceEmailBrand(notificationProfile),
		orderNumber: orderReference,
		classification,
		adminUrl: `${commerceOrigin(notificationProfile)}/admin/orders`,
	});
	const result = await resend.emails.send(
		{
			...identity.headers,
			to: [identity.notificationEmail],
			subject: `Print reconciliation blocked for order ${orderReference}`,
			text: `Automatic print reconciliation stopped for order ${orderReference}.

Classification: ${classification}

No customer failure email or automatic refund was sent.
The provider submission claim remains locked to prevent another provider POST.
This alert does not assert that the provider order is absent.
Review the provider and admin dashboards before you take manual action.`,
			html,
		},
		{ idempotencyKey: `print-reconciliation-blocked:${externalId}` },
	);
	requireCommerceEmailAccepted(result, "Reconciliation-blocked alert delivery failed");
}

/** Acknowledge the paid order before print fulfillment is confirmed. */
export async function sendCustomerConfirmation(
	resend: Resend,
	{
		session,
		customerEmail,
		shippingDetails,
		lineItems,
		orderNumber,
		fulfillmentType,
		notificationProfile = ANGELS_REST_COMMERCE_PROFILE,
	}: {
		session: OrderEmailSession;
		customerEmail: string;
		shippingDetails: ShippingDetails;
		lineItems: OrderEmailLineItem[];
		orderNumber?: string;
		/** The fulfillment recorded on the Convex order, not Checkout metadata. */
		fulfillmentType: Doc<"orders">["fulfillmentType"];
		notificationProfile?: CommerceNotificationProfile;
	},
	idempotencyKey?: string,
) {
	const identity = resolveCommerceEmailIdentity(notificationProfile, "");
	const origin = commerceOrigin(notificationProfile);
	// Only the hub serves paid downloads from /checkout/success; tenant spokes keep the
	// existing confirmation until they have a download page to link to.
	const isDigital = fulfillmentType === "digital" && isHubSite(notificationProfile.siteUrl);
	const orderReference = orderNumber ?? session.id;
	const salesTax = formatSalesTax(session);

	const digitalSection = isDigital
		? `
DOWNLOAD YOUR PURCHASE
${origin}/checkout/success?session_id=${session.id}

Your download link will remain active. If you open it from a new browser, enter the email address used at checkout to verify the order.
`
		: `
SHIPPING ADDRESS
${formatShippingAddress(shippingDetails)}

TRACK YOUR ORDER
View your order status anytime: ${origin}/orders${orderNumber ? `?order=${encodeURIComponent(orderNumber)}` : ""}

WHAT'S NEXT?
• We are arranging fulfillment for your order
• You can check progress on your order status page
• You'll receive tracking information once your order ships
`;

	const emailContent = `
Hi ${shippingDetails?.name || session.customer_details?.name || "there"},

Thank you! We have received your order and payment.

ORDER DETAILS
Order ID: ${orderReference}${salesTax ? `\nSales tax: ${salesTax}` : ""}
Total: ${formatCents(session.amount_total || 0)}

ITEMS ORDERED
${formatLineItems(lineItems)}
${digitalSection}
If you have any questions, just reply to this email.

Thank you for supporting ${notificationProfile.siteName}!

Best regards,
${notificationProfile.siteName}
${origin}
  `.trim();
	const html = renderCustomerCommerceEmailHtml({
		kind: "order_confirmation",
		brand: commerceEmailBrand(notificationProfile),
		customerName: shippingDetails?.name || session.customer_details?.name || "there",
		orderId: orderReference,
		total: formatCents(session.amount_total || 0),
		...(salesTax ? { salesTax } : {}),
		items: lineItems.map(commerceEmailItem),
		delivery: isDigital
			? {
					kind: "digital",
					downloadUrl: `${origin}/checkout/success?session_id=${encodeURIComponent(session.id)}`,
				}
			: {
					kind: "physical",
					shippingAddress: formatShippingAddress(shippingDetails),
					statusUrl: `${origin}/orders${orderNumber ? `?order=${encodeURIComponent(orderNumber)}` : ""}`,
				},
	});

	const result = await resend.emails.send(
		{
			...identity.headers,
			to: [customerEmail],
			subject: `Order received — ${orderReference}`,
			text: emailContent,
			html,
		},
		idempotencyKey ? { idempotencyKey } : undefined,
	);
	requireCommerceEmailAccepted(result, "Customer confirmation delivery failed");
}

/** Notify a customer only after a permanent fulfillment failure is durably refunded. */
export async function sendCustomerFulfillmentFailure(
	resend: Resend,
	{
		customerEmail,
		orderNumber,
		stripeRefundId,
		total,
		notificationProfile = ANGELS_REST_COMMERCE_PROFILE,
	}: {
		customerEmail: string;
		orderNumber: string;
		stripeRefundId: string;
		total: number;
		notificationProfile?: CommerceNotificationProfile;
	},
) {
	const identity = resolveCommerceEmailIdentity(notificationProfile, "");
	const html = renderCustomerCommerceEmailHtml({
		kind: "refund_issued",
		brand: commerceEmailBrand(notificationProfile),
		orderNumber,
		refundId: stripeRefundId,
		total: formatCents(total),
	});
	const result = await resend.emails.send(
		{
			...identity.headers,
			to: [customerEmail],
			subject: `Order ${orderNumber} could not be fulfilled — refund issued`,
			text: `
We could not submit order ${orderNumber} for printing, so we issued a full refund of ${formatCents(total)} to the original payment method.

Stripe refund ID: ${stripeRefundId}

The refund has been created successfully. Your bank determines when the credit appears on your statement.

We are sorry we could not complete this order for ${notificationProfile.siteName}. Reply to this email if you need any help.
			`.trim(),
			html,
		},
		{ idempotencyKey: `fulfillment-refund-customer:${stripeRefundId}` },
	);
	requireCommerceEmailAccepted(result, "Customer refund email delivery failed");
}

/** Send order notification email to admin */
export async function sendAdminNotification(
	resend: Resend,
	{
		session,
		customerEmail,
		shippingDetails,
		lineItems,
		orderNumber,
		notificationProfile = ANGELS_REST_COMMERCE_PROFILE,
	}: {
		session: OrderEmailSession;
		customerEmail: string;
		shippingDetails: ShippingDetails;
		lineItems: OrderEmailLineItem[];
		orderNumber?: string;
		notificationProfile?: CommerceNotificationProfile;
	},
	idempotencyKey?: string,
) {
	const identity = resolveCommerceEmailIdentity(notificationProfile, " Orders");
	const salesTax = formatSalesTax(session);
	const emailContent = `
🎉 NEW ORDER RECEIVED!

ORDER DETAILS
Order ID: ${session.id}
Customer: ${customerEmail}${salesTax ? `\nSales tax: ${salesTax}` : ""}
Total: ${formatCents(session.amount_total || 0)}
Payment Status: ${session.payment_status}

ITEMS TO FULFILL
${formatLineItems(lineItems)}

SHIP TO
${formatShippingAddress(shippingDetails)}

STRIPE DASHBOARD
View full details: https://dashboard.stripe.com/payments/${session.payment_intent}

---
This order was received through ${notificationProfile.siteName}.
  `.trim();
	const paymentIntentId =
		typeof session.payment_intent === "string"
			? session.payment_intent
			: (session.payment_intent?.id ?? String(session.payment_intent));
	const html = renderOwnerCommerceEmailHtml({
		kind: "new_order",
		brand: commerceEmailBrand(notificationProfile),
		orderId: session.id,
		...(orderNumber ? { orderNumber } : {}),
		customerName: shippingDetails?.name || customerEmail,
		customerEmail,
		total: formatCents(session.amount_total || 0),
		...(salesTax ? { salesTax } : {}),
		paymentStatus: String(session.payment_status),
		items: lineItems.map(commerceEmailItem),
		shippingAddress: formatShippingAddress(shippingDetails),
		stripeUrl: `https://dashboard.stripe.com/payments/${paymentIntentId}`,
	});

	const result = await resend.emails.send(
		{
			...identity.headers,
			to: [identity.notificationEmail],
			subject: orderNumber
				? `New Order ${orderNumber}: ${formatCents(session.amount_total || 0)} from ${shippingDetails?.name || customerEmail}`
				: `New Order: ${formatCents(session.amount_total || 0)} from ${shippingDetails?.name || customerEmail}`,
			text: emailContent,
			html,
		},
		idempotencyKey ? { idempotencyKey } : undefined,
	);
	requireCommerceEmailAccepted(result, "Admin order notification delivery failed");
}

/** Send payment-failed notification to the customer */
export async function sendPaymentFailedEmail(
	resend: Resend,
	{
		customerEmail,
		errorMessage,
		notificationProfile = ANGELS_REST_COMMERCE_PROFILE,
	}: {
		customerEmail: string;
		errorMessage: string;
		notificationProfile?: CommerceNotificationProfile;
	},
) {
	const identity = resolveCommerceEmailIdentity(notificationProfile, "");
	const html = renderCustomerCommerceEmailHtml({
		kind: "payment_failed",
		brand: commerceEmailBrand(notificationProfile),
		reason: errorMessage,
		shopUrl: `${commerceOrigin(notificationProfile)}/shop`,
	});
	const result = await resend.emails.send({
		...identity.headers,
		to: [customerEmail],
		subject: `Payment could not be processed - ${notificationProfile.siteName}`,
		text: `
Hi there,

We weren't able to process your recent payment.

Reason: ${errorMessage}

If you'd like to try again, visit our shop: ${commerceOrigin(notificationProfile)}/shop

If you believe this is an error or need help, just reply to this email.

Best regards,
${notificationProfile.siteName}
${commerceOrigin(notificationProfile)}
`.trim(),
		html,
	});
	requireCommerceEmailAccepted(result, "Payment-failure email delivery failed");
}

/**
 * Admin notification email for permanent fulfillment failures.
 * Sent to the resolved tenant admin after refund recovery is durable.
 */
export async function sendFulfillmentFailureAlert(
	resend: Resend,
	{
		orderNumber,
		customerEmail,
		errorSummary,
		stripeRefundId,
		total,
		notificationProfile = ANGELS_REST_COMMERCE_PROFILE,
	}: {
		orderNumber: string;
		customerEmail: string;
		errorSummary: string;
		stripeRefundId: string;
		total: number;
		notificationProfile?: CommerceNotificationProfile;
	},
) {
	const identity = resolveCommerceEmailIdentity(notificationProfile, " Alerts");
	const refundLine = `Customer auto-refunded via Stripe (refund ID: ${stripeRefundId})`;
	const html = renderOwnerCommerceEmailHtml({
		kind: "fulfillment_refund_succeeded",
		brand: commerceEmailBrand(notificationProfile),
		orderNumber,
		customerEmail,
		errorSummary,
		refundId: stripeRefundId,
		total: formatCents(total),
		adminUrl: `${commerceOrigin(notificationProfile)}/admin/orders`,
	});

	const result = await resend.emails.send(
		{
			...identity.headers,
			to: [identity.notificationEmail],
			subject: `[URGENT] Fulfillment error on order ${orderNumber}`,
			text: `
Order ${orderNumber} permanently failed at LumaPrints submission.

Customer: ${customerEmail}
Amount: ${formatCents(total)}

${refundLine}

Error details:
${errorSummary}

The order has been marked fulfillment_error in the admin dashboard.
The refund ID and terminal recovery state are stored on the order.

Admin dashboard: ${commerceOrigin(notificationProfile)}/admin/orders
`.trim(),
			html,
		},
		{ idempotencyKey: `fulfillment-refund-admin:${stripeRefundId}` },
	);
	requireCommerceEmailAccepted(result, "Admin refund email delivery failed");
}

/** Alert operators when Stripe explicitly fails or cancels an automated refund. */
export async function sendAutomatedRefundFailureAlert(
	resend: Resend,
	{
		orderNumber,
		customerEmail,
		errorSummary,
		stripeRefundId,
		refundStatus,
		total,
		notificationProfile = ANGELS_REST_COMMERCE_PROFILE,
	}: {
		orderNumber: string;
		customerEmail: string;
		errorSummary: string;
		stripeRefundId: string;
		refundStatus: "failed" | "canceled";
		total: number;
		notificationProfile?: CommerceNotificationProfile;
	},
) {
	const identity = resolveCommerceEmailIdentity(notificationProfile, " Alerts");
	const html = renderOwnerCommerceEmailHtml({
		kind: "automated_refund_failed",
		brand: commerceEmailBrand(notificationProfile),
		orderNumber,
		customerEmail,
		errorSummary,
		refundId: stripeRefundId,
		refundStatus,
		total: formatCents(total),
		adminUrl: `${commerceOrigin(notificationProfile)}/admin/orders`,
	});
	const result = await resend.emails.send(
		{
			...identity.headers,
			to: [identity.notificationEmail],
			subject: `[ACTION REQUIRED] Refund ${refundStatus} for order ${orderNumber}`,
			text: `Automated fulfillment refund did not succeed.

Order: ${orderNumber}
Customer: ${customerEmail}
Amount: ${formatCents(total)}
Stripe refund ID: ${stripeRefundId}
Stripe refund status: ${refundStatus}

Fulfillment error:
${errorSummary}

No customer refund-success email was sent. The order is durably blocked for operator review.
Review Stripe and the admin dashboard before taking further action:
${commerceOrigin(notificationProfile)}/admin/orders`,
			html,
		},
		{ idempotencyKey: `fulfillment-refund-failed:${stripeRefundId}` },
	);
	requireCommerceEmailAccepted(result, "Refund-failure alert delivery failed");
}

/** Alert operators when an automated refund remains nonterminal past its retry bound. */
export async function sendAutomatedRefundAttentionAlert(
	resend: Resend,
	{
		orderNumber,
		customerEmail,
		errorSummary,
		stripeRefundId,
		refundStatus,
		attentionReason,
		notificationIdentity,
		total,
		notificationProfile = ANGELS_REST_COMMERCE_PROFILE,
	}: {
		orderNumber: string;
		customerEmail: string;
		errorSummary: string;
		stripeRefundId?: string;
		refundStatus?: "pending" | "requires_action";
		attentionReason: "attempts_exhausted" | "age_exceeded" | "request_outcome_unknown";
		notificationIdentity: string;
		total: number;
		notificationProfile?: CommerceNotificationProfile;
	},
) {
	const identity = resolveCommerceEmailIdentity(notificationProfile, " Alerts");
	const reason =
		attentionReason === "request_outcome_unknown"
			? "The refund request outcome is unknown. Do not submit another refund automatically."
			: attentionReason === "age_exceeded"
				? "The refund exceeded the allowed pending age."
				: "The refund exhausted the allowed automatic status checks.";
	if (!/^[A-Za-z0-9_-]{1,180}$/.test(notificationIdentity))
		throw new Error("Refund-attention notification identity is missing");
	const providerDetails =
		stripeRefundId === undefined
			? "Stripe refund ID: not observed\nStripe refund status: unknown"
			: `Stripe refund ID: ${stripeRefundId}\nStripe refund status: ${refundStatus}`;
	const html = renderOwnerCommerceEmailHtml({
		kind: "automated_refund_attention",
		brand: commerceEmailBrand(notificationProfile),
		orderNumber,
		customerEmail,
		errorSummary,
		...(stripeRefundId ? { refundId: stripeRefundId } : {}),
		...(refundStatus ? { refundStatus } : {}),
		reason,
		total: formatCents(total),
		adminUrl: `${commerceOrigin(notificationProfile)}/admin/orders`,
	});
	const result = await resend.emails.send(
		{
			...identity.headers,
			to: [identity.notificationEmail],
			subject: `[ACTION REQUIRED] Refund needs attention for order ${orderNumber}`,
			text: `Automated fulfillment refund still needs operator attention.

Order: ${orderNumber}
Customer: ${customerEmail}
Amount: ${formatCents(total)}
${providerDetails}

${reason}

Fulfillment error:
${errorSummary}

No refund success was inferred and no customer refund-success email was sent.
Signed Stripe refund updates may still resolve this order automatically.
Review Stripe and the admin dashboard:
${commerceOrigin(notificationProfile)}/admin/orders`,
			html,
		},
		{
			idempotencyKey: `fulfillment-refund-attention:order:${notificationIdentity}`,
		},
	);
	requireCommerceEmailAccepted(result, "Refund-attention alert delivery failed");
}
