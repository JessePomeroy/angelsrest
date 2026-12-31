import type Stripe from "stripe";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	verifyReadiness: vi.fn(),
	convexQuery: vi.fn(),
	convexMutation: vi.fn(),
	stripeSessionCreate: vi.fn(),
	resolveStripeTenantForSite: vi.fn(),
	env: {
		ORDER_PRODUCERS_STATE: "closed" as string | undefined,
		WEBHOOK_SECRET: "test-webhook-secret" as string | undefined,
	},
}));

vi.mock("$lib/server/clientPaymentReadiness.server", () => ({
	verifyClientPaymentReadiness: mocks.verifyReadiness,
}));

vi.mock("$lib/server/convexClient", () => ({
	getConvex: () => ({ query: mocks.convexQuery, mutation: mocks.convexMutation }),
}));

vi.mock("$lib/server/stripeClient", () => ({
	getStripe: () => ({
		checkout: { sessions: { create: mocks.stripeSessionCreate } },
	}),
}));

vi.mock("$lib/server/stripeTenant", () => ({
	resolveStripeTenantForSite: mocks.resolveStripeTenantForSite,
}));

vi.mock("$convex/api", () => ({
	api: {
		invoices: {
			prepareCheckout: "invoices.prepareCheckout",
			recordCheckoutStarted: "invoices.recordCheckoutStarted",
		},
		portal: { getInvoiceCheckoutTarget: "portal.getInvoiceCheckoutTarget" },
	},
}));

vi.mock("$env/dynamic/private", () => ({
	env: mocks.env,
}));

vi.mock("$lib/server/runtimeConfig", () => ({
	getPublicSiteOrigin: () => "https://angelsrest.test",
}));

vi.mock("$lib/config/site", () => ({
	SITE_DOMAIN: "angelsrest.online",
}));

import { POST } from "../+server";

function makeRequest(body: unknown) {
	return {
		request: new Request("https://angelsrest.test/api/invoice/checkout", {
			method: "POST",
			body: JSON.stringify(body),
		}),
	} as Parameters<typeof POST>[0];
}

describe("invoice checkout route", () => {
	beforeEach(() => {
		vi.resetAllMocks();
		mocks.verifyReadiness.mockResolvedValue({ livemode: false });
		mocks.env.ORDER_PRODUCERS_STATE = "closed";
		mocks.env.WEBHOOK_SECRET = "test-webhook-secret";
		mocks.stripeSessionCreate.mockResolvedValue({
			id: "cs_invoice_123",
			url: "https://stripe.test/invoice",
		});
		mocks.convexQuery.mockResolvedValue({
			invoiceId: "invoice-123",
			siteUrl: "angelsrest.online",
			status: "sent",
			taxPercent: 10,
			items: [
				{ description: "Design work", quantity: 2, unitPrice: 1250 },
				{ description: "Print credit", quantity: 1, unitPrice: 426 },
			],
		});
		mocks.resolveStripeTenantForSite.mockResolvedValue({
			siteUrl: "angelsrest.online",
		});
		mocks.convexMutation.mockImplementation(async (ref) => {
			if (ref !== "invoices.prepareCheckout") return null;
			const invoice = await mocks.convexQuery();
			const { calculateInvoiceAmounts } = await import(
				"../../../../../../packages/crm-api/src/invoiceAmounts"
			);
			const amounts = calculateInvoiceAmounts(invoice.items, invoice.taxPercent);
			return {
				_id: "checkout-123",
				fingerprint: "revision-fingerprint",
				items: invoice.items,
				taxPercent: invoice.taxPercent,
				origin: "https://angelsrest.test",
				amountCents: amounts.totalCents - (invoice.paidAmount ?? 0),
				paidBeforeCents: invoice.paidAmount ?? 0,
				expiresAt: 1900000000,
			};
		});
	});

	it("creates and records invoice checkout while order producers are closed", async () => {
		mocks.env.ORDER_PRODUCERS_STATE = "closed";
		const response = await POST(makeRequest({ token: "portal-token-123" }));

		await expect(response.json()).resolves.toEqual({ url: "https://stripe.test/invoice" });
		expect(mocks.convexQuery).toHaveBeenCalledWith("portal.getInvoiceCheckoutTarget", {
			token: "portal-token-123",
			webhookSecret: "test-webhook-secret",
		});

		const params = mocks.stripeSessionCreate.mock
			.calls[0]?.[0] as Stripe.Checkout.SessionCreateParams;
		const requestOptions = mocks.stripeSessionCreate.mock.calls[0]?.[1] as
			| Stripe.RequestOptions
			| undefined;
		const checkoutFingerprint = "revision-fingerprint";

		const idempotencyKey = requestOptions?.idempotencyKey;
		expect(idempotencyKey).toBe("invoice-checkout:checkout-123");
		expect(idempotencyKey).not.toContain("portal-token-123");
		expect(mocks.resolveStripeTenantForSite).toHaveBeenCalledWith("angelsrest.online", {
			requirePlatformClient: true,
		});
		expect(params.mode).toBe("payment");
		expect(params.payment_method_types).toEqual(["card"]);
		expect(params.shipping_address_collection).toBeUndefined();
		expect(params.success_url).toBe(
			"https://angelsrest.test/invoice/payment-success?session_id={CHECKOUT_SESSION_ID}",
		);
		expect(params.cancel_url).toBe("https://angelsrest.test/invoice/payment-canceled");
		expect(params.metadata).toEqual({
			type: "invoice_payment",
			invoiceId: "invoice-123",
			siteUrl: "angelsrest.online",
			invoiceCheckoutId: "checkout-123",
			checkoutFingerprint,
			commerceTenantSiteUrl: "angelsrest.online",
		});
		expect(mocks.convexMutation).toHaveBeenCalledWith("invoices.recordCheckoutStarted", {
			webhookSecret: "test-webhook-secret",
			invoiceId: "invoice-123",
			siteUrl: "angelsrest.online",
			stripeCheckoutSessionId: "cs_invoice_123",
			checkoutId: "checkout-123",
			stripeCheckoutFingerprint: checkoutFingerprint,
		});
		expect(params.payment_intent_data).toEqual({
			metadata: { commerceTenantSiteUrl: "angelsrest.online" },
		});
		expect(params.line_items).toEqual([
			expect.objectContaining({
				quantity: 2,
				price_data: expect.objectContaining({
					unit_amount: 1250,
					product_data: expect.objectContaining({ name: "Design work" }),
				}),
			}),
			expect.objectContaining({
				quantity: 1,
				price_data: expect.objectContaining({
					unit_amount: 426,
					product_data: expect.objectContaining({ name: "Print credit" }),
				}),
			}),
			expect.objectContaining({
				quantity: 1,
				price_data: expect.objectContaining({
					unit_amount: 293,
					product_data: expect.objectContaining({ name: "Tax (10%)" }),
				}),
			}),
		]);
	});

	it("rejects paid invoices before creating a Stripe session", async () => {
		mocks.convexQuery.mockResolvedValue({
			invoiceId: "invoice-123",
			siteUrl: "angelsrest.online",
			status: "paid",
			items: [],
		});

		await expect(POST(makeRequest({ token: "portal-token-123" }))).rejects.toMatchObject({
			status: 400,
		});
		expect(mocks.stripeSessionCreate).not.toHaveBeenCalled();
	});

	it("bills fractional quantities as rounded whole-cent lines with matching tax", async () => {
		mocks.convexQuery.mockResolvedValue({
			invoiceId: "invoice-123",
			siteUrl: "angelsrest.online",
			status: "sent",
			taxPercent: 6.25,
			items: [
				{ description: "Half hour A", quantity: 0.5, unitPrice: 1999 },
				{ description: "Half hour B", quantity: 0.5, unitPrice: 1999 },
			],
		});
		await POST(makeRequest({ token: "portal-token-123" }));
		const params = mocks.stripeSessionCreate.mock
			.calls[0][0] as Stripe.Checkout.SessionCreateParams;
		expect(params.line_items).toEqual([
			expect.objectContaining({
				quantity: 1,
				price_data: expect.objectContaining({
					unit_amount: 1000,
					product_data: expect.objectContaining({ name: "Half hour A (0.5 units)" }),
				}),
			}),
			expect.objectContaining({
				quantity: 1,
				price_data: expect.objectContaining({
					unit_amount: 1000,
					product_data: expect.objectContaining({ name: "Half hour B (0.5 units)" }),
				}),
			}),
			expect.objectContaining({
				quantity: 1,
				price_data: expect.objectContaining({ unit_amount: 125 }),
			}),
		]);
		const firstKey = mocks.stripeSessionCreate.mock.calls[0][1].idempotencyKey;
		await POST(makeRequest({ token: "portal-token-123" }));
		expect(mocks.stripeSessionCreate.mock.calls[1][1].idempotencyKey).toBe(firstKey);
		mocks.convexQuery.mockResolvedValue({
			invoiceId: "invoice-123",
			siteUrl: "angelsrest.online",
			status: "sent",
			taxPercent: 6.25,
			items: [
				{ description: "Half hour A", quantity: 0.5001, unitPrice: 1999 },
				{ description: "Half hour B", quantity: 0.5, unitPrice: 1999 },
			],
		});
		const prepare = mocks.convexMutation.getMockImplementation();
		if (!prepare) throw new Error("Missing checkout fixture");
		mocks.convexMutation.mockImplementation(async (ref) => {
			const value = await prepare(ref);
			return value ? { ...value, _id: "checkout-revised" } : value;
		});
		await POST(makeRequest({ token: "portal-token-123" }));
		expect(mocks.stripeSessionCreate.mock.calls[2][1].idempotencyKey).not.toBe(firstKey);
	});

	it.each([
		{ quantity: 0, unitPrice: 100 },
		{ quantity: -0.5, unitPrice: 100 },
		{ quantity: Number.NaN, unitPrice: 100 },
		{ quantity: Number.POSITIVE_INFINITY, unitPrice: 100 },
		{ quantity: 0.5, unitPrice: 100.5 },
		{ quantity: 0.5, unitPrice: -100 },
		{ quantity: 2, unitPrice: Number.MAX_SAFE_INTEGER },
	])("rejects invalid stored invoice amounts before provider I/O: %j", async (item) => {
		mocks.convexQuery.mockResolvedValue({
			invoiceId: "invoice-123",
			siteUrl: "angelsrest.online",
			status: "sent",
			items: [{ description: "Invalid", ...item }],
		});
		await expect(POST(makeRequest({ token: "portal-token-123" }))).rejects.toMatchObject({
			status: 400,
		});
		expect(mocks.resolveStripeTenantForSite).not.toHaveBeenCalled();
		expect(mocks.stripeSessionCreate).not.toHaveBeenCalled();
		expect(mocks.convexMutation).not.toHaveBeenCalled();
	});

	it("retains the online minimum for fractional sub-cent lines", async () => {
		mocks.convexQuery.mockResolvedValue({
			invoiceId: "invoice-123",
			siteUrl: "angelsrest.online",
			status: "sent",
			items: [{ description: "Tiny", quantity: 0.001, unitPrice: 100 }],
		});
		await expect(POST(makeRequest({ token: "portal-token-123" }))).rejects.toMatchObject({
			status: 400,
		});
		expect(mocks.stripeSessionCreate).not.toHaveBeenCalled();
	});

	it("rejects non-payable invoice statuses before creating a Stripe session", async () => {
		mocks.convexQuery.mockResolvedValue({
			invoiceId: "invoice-123",
			siteUrl: "angelsrest.online",
			status: "draft",
			items: [{ description: "Design work", quantity: 1, unitPrice: 10 }],
		});

		await expect(POST(makeRequest({ token: "portal-token-123" }))).rejects.toMatchObject({
			status: 400,
		});
		expect(mocks.resolveStripeTenantForSite).not.toHaveBeenCalled();
		expect(mocks.stripeSessionCreate).not.toHaveBeenCalled();
	});

	it("fails checkout when the open session cannot be recorded", async () => {
		const prepare = mocks.convexMutation.getMockImplementation();
		if (!prepare) throw new Error("Missing checkout fixture");
		mocks.convexMutation.mockImplementation(async (ref) => {
			if (ref === "invoices.recordCheckoutStarted") throw new Error("record failed");
			return prepare(ref);
		});

		await expect(POST(makeRequest({ token: "portal-token-123" }))).rejects.toMatchObject({
			status: 500,
			body: {
				message: "payment is temporarily unavailable. please contact the business.",
			},
		});
		expect(mocks.stripeSessionCreate).toHaveBeenCalledTimes(1);
	});

	it("rejects missing webhook auth before creating a Stripe session", async () => {
		mocks.env.WEBHOOK_SECRET = undefined;

		await expect(POST(makeRequest({ token: "portal-token-123" }))).rejects.toMatchObject({
			status: 500,
			body: {
				message: "payment is temporarily unavailable. please contact the business.",
			},
		});
		expect(mocks.resolveStripeTenantForSite).not.toHaveBeenCalled();
		expect(mocks.stripeSessionCreate).not.toHaveBeenCalled();
		expect(mocks.convexMutation).not.toHaveBeenCalled();
	});

	it("omits the tax line when invoice tax is zero", async () => {
		mocks.convexQuery.mockResolvedValue({
			invoiceId: "invoice-123",
			siteUrl: "angelsrest.online",
			status: "sent",
			taxPercent: 0,
			items: [{ description: "Design work", quantity: 1, unitPrice: 1250 }],
		});

		await POST(makeRequest({ token: "portal-token-123" }));

		const params = mocks.stripeSessionCreate.mock
			.calls[0]?.[0] as Stripe.Checkout.SessionCreateParams;
		expect(params.line_items).toHaveLength(1);
		expect(params.line_items?.[0]).toEqual(
			expect.objectContaining({
				quantity: 1,
				price_data: expect.objectContaining({
					unit_amount: 1250,
					product_data: expect.objectContaining({ name: "Design work" }),
				}),
			}),
		);
	});

	it("rejects requests missing a portal token before querying Convex", async () => {
		await expect(POST(makeRequest({}))).rejects.toMatchObject({ status: 400 });

		expect(mocks.convexQuery).not.toHaveBeenCalled();
		expect(mocks.stripeSessionCreate).not.toHaveBeenCalled();
	});

	it("rejects legacy raw invoice id requests before querying Convex", async () => {
		await expect(POST(makeRequest({ invoiceId: "invoice-123" }))).rejects.toMatchObject({
			status: 400,
		});

		expect(mocks.convexQuery).not.toHaveBeenCalled();
		expect(mocks.stripeSessionCreate).not.toHaveBeenCalled();
	});

	it("rejects an unresolved invoice checkout target before creating a Stripe session", async () => {
		mocks.convexQuery.mockResolvedValue(null);

		await expect(POST(makeRequest({ token: "missing-token" }))).rejects.toMatchObject({
			status: 404,
		});
		expect(mocks.stripeSessionCreate).not.toHaveBeenCalled();
	});

	it("rejects invalid invoice tax before creating a Stripe session", async () => {
		mocks.convexQuery.mockResolvedValue({
			invoiceId: "invoice-123",
			siteUrl: "angelsrest.online",
			status: "sent",
			taxPercent: 101,
			items: [{ description: "Design work", quantity: 1, unitPrice: 10 }],
		});

		await expect(POST(makeRequest({ token: "portal-token-123" }))).rejects.toMatchObject({
			status: 400,
		});
		expect(mocks.stripeSessionCreate).not.toHaveBeenCalled();
	});

	it.each(["missing-account", "unavailable"])(
		"withholds client service payment when %s",
		async (failure) => {
			mocks.resolveStripeTenantForSite.mockResolvedValueOnce({
				siteUrl: "client.example",
				tenantId: "tenant_05eb6092-5d8c-43ce-ad26-1a59522bd07b",
				...(failure === "unavailable"
					? { stripeConnectedAccountId: "acct_1234567890TenantA" }
					: {}),
			});
			if (failure === "unavailable") {
				const { ClientPaymentUnavailableError } = await import("$lib/server/stripeConnect");
				mocks.verifyReadiness.mockRejectedValueOnce(new ClientPaymentUnavailableError());
			}
			await expect(POST(makeRequest({ token: "authorized-token" }))).rejects.toMatchObject({
				status: 503,
			});
			expect(mocks.stripeSessionCreate).not.toHaveBeenCalled();
			expect(mocks.convexMutation).not.toHaveBeenCalled();
		},
	);

	it("routes tenant invoices through the token site and connected Stripe account", async () => {
		mocks.convexQuery.mockResolvedValue({
			invoiceId: "invoice-tenant-123",
			siteUrl: "zippymiggy.com",
			status: "sent",
			taxPercent: 0,
			items: [{ description: "Session balance", quantity: 1, unitPrice: 10000 }],
		});
		mocks.resolveStripeTenantForSite.mockResolvedValueOnce({
			siteUrl: "zippymiggy.com",
			stripeConnectedAccountId: "acct_1234567890TenantA",
			tenantId: "tenant_05eb6092-5d8c-43ce-ad26-1a59522bd07b",
		});

		await POST(makeRequest({ token: "tenant-token" }));

		const params = mocks.stripeSessionCreate.mock
			.calls[0]?.[0] as Stripe.Checkout.SessionCreateParams;
		const requestOptions = mocks.stripeSessionCreate.mock.calls[0]?.[1] as Stripe.RequestOptions;

		expect(mocks.resolveStripeTenantForSite).toHaveBeenCalledWith("zippymiggy.com", {
			requirePlatformClient: true,
		});
		expect(params.metadata).toEqual({
			type: "invoice_payment",
			invoiceId: "invoice-tenant-123",
			siteUrl: "zippymiggy.com",
			invoiceCheckoutId: "checkout-123",
			commerceTenantSiteUrl: "zippymiggy.com",
			commerceTenantId: "tenant_05eb6092-5d8c-43ce-ad26-1a59522bd07b",
			checkoutFingerprint: "revision-fingerprint",
		});
		expect(mocks.verifyReadiness).toHaveBeenCalledOnce();
		expect(mocks.convexQuery).toHaveBeenCalledBefore(mocks.verifyReadiness);
		expect(params.payment_intent_data).toEqual({
			metadata: {
				commerceTenantSiteUrl: "zippymiggy.com",
				commerceTenantId: "tenant_05eb6092-5d8c-43ce-ad26-1a59522bd07b",
			},
		});
		expect(requestOptions).toEqual({
			stripeAccount: "acct_1234567890TenantA",
			idempotencyKey: "invoice-checkout:checkout-123",
		});
	});

	it("does not inflate stored cent amounts before sending them to Stripe", async () => {
		mocks.convexQuery.mockResolvedValue({
			invoiceId: "invoice-123",
			siteUrl: "angelsrest.online",
			status: "sent",
			taxPercent: 0,
			items: [{ description: "Smoke invoice", quantity: 1, unitPrice: 50 }],
		});

		await POST(makeRequest({ token: "portal-token-123" }));

		const params = mocks.stripeSessionCreate.mock
			.calls[0]?.[0] as Stripe.Checkout.SessionCreateParams;
		expect(params.line_items?.[0]).toEqual(
			expect.objectContaining({
				quantity: 1,
				price_data: expect.objectContaining({
					unit_amount: 50,
					product_data: expect.objectContaining({ name: "Smoke invoice" }),
				}),
			}),
		);
	});

	it("rejects invoice totals below Stripe's USD minimum before creating checkout", async () => {
		mocks.convexQuery.mockResolvedValue({
			invoiceId: "invoice-123",
			siteUrl: "angelsrest.online",
			status: "sent",
			taxPercent: 0,
			items: [{ description: "One cent test", quantity: 1, unitPrice: 1 }],
		});

		await expect(POST(makeRequest({ token: "portal-token-123" }))).rejects.toMatchObject({
			status: 400,
			body: {
				message: "Invoice total must be at least $0.50 to pay online.",
			},
		});
		expect(mocks.resolveStripeTenantForSite).not.toHaveBeenCalled();
		expect(mocks.stripeSessionCreate).not.toHaveBeenCalled();
	});

	it("uses the same idempotency key for different tokens on the same invoice contents", async () => {
		await POST(makeRequest({ token: "first-token" }));
		await POST(makeRequest({ token: "second-token" }));

		const firstOptions = mocks.stripeSessionCreate.mock.calls[0]?.[1] as Stripe.RequestOptions;
		const secondOptions = mocks.stripeSessionCreate.mock.calls[1]?.[1] as Stripe.RequestOptions;

		expect(firstOptions.idempotencyKey).toBe(secondOptions.idempotencyKey);
		expect(firstOptions.idempotencyKey).not.toContain("first-token");
		expect(secondOptions.idempotencyKey).not.toContain("second-token");
	});
	it("uses the frozen current balance when the invoice changes after the initial read", async () => {
		mocks.convexMutation.mockImplementation(async (ref) =>
			ref === "invoices.prepareCheckout"
				? {
						_id: "checkout-new",
						fingerprint: "1:5000:20000",
						items: [{ description: "Revised", quantity: 1, unitPrice: 20000 }],
						taxPercent: 0,
						origin: "https://angelsrest.test",
						amountCents: 15000,
						paidBeforeCents: 5000,
						expiresAt: 1900000000,
					}
				: null,
		);
		await POST(makeRequest({ token: "token" }));
		const [params, options] = mocks.stripeSessionCreate.mock.calls[0];
		expect(params.line_items).toEqual([
			expect.objectContaining({
				quantity: 1,
				price_data: expect.objectContaining({ unit_amount: 15000 }),
			}),
		]);
		expect(params.metadata.invoiceCheckoutId).toBe("checkout-new");
		expect(params.expires_at).toBe(1900000000);
		expect(options.idempotencyKey).toBe("invoice-checkout:checkout-new");
	});
	it("does not contact Stripe if snapshot reservation fails", async () => {
		mocks.convexMutation.mockRejectedValue(new Error("invoice changed or is no longer payable"));
		await expect(POST(makeRequest({ token: "token" }))).rejects.toMatchObject({ status: 500 });
		expect(mocks.stripeSessionCreate).not.toHaveBeenCalled();
	});
});
