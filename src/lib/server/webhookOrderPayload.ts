import type Stripe from "stripe";
import type {
	CheckoutSnapshotInput,
	CheckoutSnapshotV1,
} from "$lib/server/checkoutSnapshotConsumer";
import { CheckoutSnapshotProtocolError } from "$lib/server/checkoutSnapshotConsumer";
import type { ShippingDetails } from "$lib/server/webhookEmails";
import type { CheckoutIntakeSession } from "../../../packages/crm-api/convex/helpers/commerceIntakeEnvelope";

export type ConvexOrderCreatePayload = {
	webhookSecret: string;
	tenantId?: string;
	siteUrl: string;
	stripeSessionId: string;
	customerEmail: string;
	customerName?: string;
	shippingRecipientName?: string;
	stripePaymentIntentId?: string;
	stripeConnectedAccountId?: string;
	stripePaymentCurrency?: string;
	stripePaymentLivemode?: boolean;
	stripeSessionCreatedAt?: number;
	stripeSessionExpiresAt?: number;
	checkoutSnapshot?: CheckoutSnapshotV1;
	checkoutSnapshotReservation?: { version: 2; handle: string };
	checkoutSessionAdmission?: { version: 1; handleHash: string };
	shippingAddress?: {
		line1: string;
		line2?: string;
		city: string;
		state: string;
		postalCode: string;
		country: string;
	};
	items: Array<{
		productName: string;
		quantity: number;
		price: number;
	}>;
	total: number;
	subtotal?: number;
	/** Sent only when tax was charged, so a backend without the field still accepts untaxed orders. */
	tax?: number;
	fulfillmentType: "self" | "digital";
	paperName?: string;
	paperSubcategoryId?: string;
};

export function buildConvexOrderCreatePayload({
	session,
	shippingDetails,
	lineItems,
	tenantId,
	siteUrl,
	webhookSecret,
	stripeRequestOptions,
	checkoutSnapshotInput = { protocol: "legacy" },
	checkoutSessionAdmission,
}: {
	session: CheckoutIntakeSession;
	shippingDetails: ShippingDetails;
	lineItems: Stripe.LineItem[];
	tenantId?: string;
	siteUrl: string;
	webhookSecret: string;
	stripeRequestOptions?: Stripe.RequestOptions;
	checkoutSnapshotInput?: CheckoutSnapshotInput;
	checkoutSessionAdmission?: { version: 1; handleHash: string };
}): ConvexOrderCreatePayload {
	const rawPaymentIntent = session.payment_intent;
	const stripePaymentIntentId =
		typeof rawPaymentIntent === "string" ? rawPaymentIntent : rawPaymentIntent?.id;
	// Snapshot orders take fulfillment from the durable Convex snapshot, never from metadata.
	const isDigital =
		checkoutSnapshotInput.protocol === "legacy" && session.metadata?.isDigital === "true";
	const printInputVersion = session.metadata?.printInputVersion;
	if (printInputVersion !== undefined && printInputVersion !== "1") {
		throw new CheckoutSnapshotProtocolError("Unsupported frozen print protocol");
	}
	const tax = lineItems.reduce((sum, item) => sum + (item.amount_tax ?? 0), 0);

	return {
		webhookSecret,
		...(tenantId === undefined ? {} : { tenantId }),
		siteUrl,
		stripeSessionId: session.id,
		customerEmail: session.customer_details?.email || "",
		customerName: session.customer_details?.name || shippingDetails?.name || undefined,
		// The durable server-stamped marker survives disabling capture for new checkouts.
		...(printInputVersion === "1"
			? { shippingRecipientName: shippingDetails?.name || undefined }
			: {}),
		stripePaymentIntentId: stripePaymentIntentId || undefined,
		stripePaymentCurrency: session.currency || undefined,
		stripePaymentLivemode: session.livemode,
		...(stripeRequestOptions?.stripeAccount
			? { stripeConnectedAccountId: stripeRequestOptions.stripeAccount }
			: {}),
		...(checkoutSnapshotInput.protocol === "inline-v1"
			? { checkoutSnapshot: checkoutSnapshotInput.snapshot }
			: checkoutSnapshotInput.protocol === "handle-v2"
				? { checkoutSnapshotReservation: checkoutSnapshotInput.reservation }
				: {}),
		...(checkoutSessionAdmission ? { checkoutSessionAdmission } : {}),
		...(session.created === undefined ? {} : { stripeSessionCreatedAt: session.created }),
		...(session.expires_at === undefined ? {} : { stripeSessionExpiresAt: session.expires_at }),
		shippingAddress: shippingDetails?.address
			? {
					line1: shippingDetails.address.line1 || "",
					line2: shippingDetails.address.line2 || undefined,
					city: shippingDetails.address.city || "",
					state: shippingDetails.address.state || "",
					postalCode: shippingDetails.address.postal_code || "",
					country: shippingDetails.address.country || "",
				}
			: undefined,
		items: lineItems.map((item) => ({
			productName: item.description || "Unknown Product",
			quantity: item.quantity || 1,
			// Item prices exclude sales tax; the order total includes it.
			price: item.amount_total - (item.amount_tax ?? 0) || item.price?.unit_amount || 0,
		})),
		total: session.amount_total || 0,
		subtotal: session.amount_subtotal || undefined,
		...(tax > 0 ? { tax } : {}),
		fulfillmentType: isDigital ? "digital" : "self",
		paperName: session.metadata?.paperName || undefined,
		paperSubcategoryId: session.metadata?.paperSubcategoryId || undefined,
	};
}
