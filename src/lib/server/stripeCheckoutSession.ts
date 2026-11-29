import type Stripe from "stripe";
import { assertOrderProducersOpen } from "$lib/server/orderProducerGate";
import type { TenantStripeCheckoutOptions } from "$lib/server/stripeConnect";

type AllowedCountry = NonNullable<
	Stripe.Checkout.SessionCreateParams["shipping_address_collection"]
>["allowed_countries"][number];

export interface CheckoutLineItemInput {
	name: string;
	description?: string;
	imageUrl?: string;
	unitAmountCents: number;
	quantity?: number;
}

interface CreatePaymentCheckoutSessionBase {
	stripe: Stripe;
	lineItems: Stripe.Checkout.SessionCreateParams.LineItem[];
	successUrl: string;
	cancelUrl: string;
	metadata: Stripe.MetadataParam;
	shippingAllowedCountries?: AllowedCountry[];
	tenantCheckout?: TenantStripeCheckoutOptions;
}

export type CreatePaymentCheckoutSessionOptions = CreatePaymentCheckoutSessionBase &
	(
		| {
				purpose: "invoice-payment";
				idempotencyKey?: string;
				expiresAt?: number;
				/** Invoices carry their own tax line. */
				automaticTax?: never;
		  }
		| {
				purpose: "order";
				idempotencyKey: string;
				expiresAt: number;
				/**
				 * Stripe Tax adds sales tax on top of the listed prices. Hub-owned checkout only.
				 * `digitalLines` marks, per line item, downloads that are not shipped goods.
				 */
				automaticTax?: { digitalLines: readonly boolean[] };
		  }
	);

export interface PaymentCheckoutSessionResult {
	sessionId: string;
	url: string | null;
	expiresAt?: number;
}

export function buildCheckoutLineItem({
	name,
	description,
	imageUrl,
	unitAmountCents,
	quantity = 1,
}: CheckoutLineItemInput): Stripe.Checkout.SessionCreateParams.LineItem {
	const productData: Stripe.Checkout.SessionCreateParams.LineItem.PriceData.ProductData = {
		name,
		images: imageUrl ? [imageUrl] : [],
	};
	if (description) {
		productData.description = description;
	}

	return {
		price_data: {
			currency: "usd",
			product_data: productData,
			unit_amount: unitAmountCents,
		},
		quantity,
	};
}

export async function createPaymentCheckoutSession({
	purpose,
	stripe,
	lineItems,
	successUrl,
	cancelUrl,
	metadata,
	shippingAllowedCountries,
	tenantCheckout,
	idempotencyKey,
	expiresAt,
	automaticTax,
}: CreatePaymentCheckoutSessionOptions): Promise<PaymentCheckoutSessionResult> {
	if (purpose !== "invoice-payment") assertOrderProducersOpen();
	// Connected accounts own their tax registrations; this platform setting never applies to them.
	if (
		automaticTax &&
		(tenantCheckout?.requestOptions?.stripeAccount ||
			automaticTax.digitalLines.length !== lineItems.length)
	)
		throw new Error("Automatic tax is limited to hub-owned checkout lines");
	if (
		purpose === "order" &&
		(!idempotencyKey ||
			!Number.isSafeInteger(expiresAt) ||
			metadata.checkoutAdmissionVersion !== "1" ||
			!/^[0-9a-f]{64}$/.test(String(metadata.checkoutAdmissionHandleHash)))
	)
		throw new Error("Order Checkout admission is invalid");
	const finalMetadata = {
		...metadata,
		...(tenantCheckout?.metadata ?? {}),
	};
	validateStripeMetadata(finalMetadata);
	const requestOptions =
		tenantCheckout?.requestOptions || idempotencyKey
			? {
					...tenantCheckout?.requestOptions,
					...(idempotencyKey ? { idempotencyKey } : {}),
				}
			: undefined;

	const session = await stripe.checkout.sessions.create(
		{
			payment_method_types: ["card"],
			...(shippingAllowedCountries
				? {
						shipping_address_collection: {
							allowed_countries: shippingAllowedCountries,
						},
					}
				: {}),
			line_items: automaticTax
				? lineItems.map((line, index) => taxedLineItem(line, automaticTax.digitalLines[index]))
				: lineItems,
			...(automaticTax ? { automatic_tax: { enabled: true } } : {}),
			mode: "payment",
			success_url: successUrl,
			cancel_url: cancelUrl,
			metadata: finalMetadata,
			...(expiresAt === undefined ? {} : { expires_at: expiresAt }),
			...(tenantCheckout?.session ?? {}),
		},
		requestOptions,
	);

	return {
		sessionId: session.id,
		url: session.url,
		...(expiresAt === undefined ? {} : { expiresAt }),
	};
}

/** Stripe's general category for electronically supplied goods. */
const DIGITAL_DOWNLOAD_TAX_CODE = "txcd_10000000";

/**
 * Pins tax on top of the listed price instead of following the account's dashboard default.
 * Shipped goods keep the account's default tax code; downloads must not be taxed as shipped goods.
 */
function taxedLineItem(
	line: Stripe.Checkout.SessionCreateParams.LineItem,
	digital: boolean,
): Stripe.Checkout.SessionCreateParams.LineItem {
	const price = line.price_data;
	if (!price?.product_data) throw new Error("Automatic tax requires inline prices");
	return {
		...line,
		price_data: {
			...price,
			tax_behavior: "exclusive",
			...(digital
				? { product_data: { ...price.product_data, tax_code: DIGITAL_DOWNLOAD_TAX_CODE } }
				: {}),
		},
	};
}

function validateStripeMetadata(metadata: Stripe.MetadataParam) {
	const entries = Object.entries(metadata);
	if (
		entries.length > 50 ||
		entries.some(
			([key, value]) =>
				!key ||
				key.length > 40 ||
				key.includes("[") ||
				key.includes("]") ||
				typeof value !== "string" ||
				value.length > 500,
		)
	)
		throw new Error("Invalid Stripe metadata");
}
