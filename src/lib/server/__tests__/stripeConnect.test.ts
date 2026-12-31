import { describe, expect, it } from "vitest";
import {
	buildTenantCheckoutOptions,
	buildTenantRefundOptions,
	calculatePlatformFeeAmount,
	PLATFORM_PRINT_FEE_RATE,
} from "$lib/server/stripeConnect";

describe("Stripe Connect tenant helpers", () => {
	it("calculates the locked 5% platform fee for print subtotals", () => {
		expect(PLATFORM_PRINT_FEE_RATE).toBe(0.05);
		expect(calculatePlatformFeeAmount({ kind: "print", subtotalCents: 10_099 })).toBe(504);
	});

	it("does not charge a platform fee for service checkout", () => {
		expect(calculatePlatformFeeAmount({ kind: "service", subtotalCents: 10_099 })).toBe(0);
	});

	it("creates a direct platform checkout for the hub tenant", () => {
		const options = buildTenantCheckoutOptions({
			tenant: { siteUrl: "angelsrest.online" },
			kind: "print",
			subtotalCents: 10_000,
		});

		expect(options).toEqual({
			session: {
				payment_intent_data: {
					metadata: { commerceTenantSiteUrl: "angelsrest.online" },
				},
			},
			metadata: { commerceTenantSiteUrl: "angelsrest.online" },
			requestOptions: undefined,
			platformFeeAmount: 0,
		});
	});

	it("stamps an approved opaque tenant identity beside its compatibility domain", () => {
		const tenantId = "tenant_05eb6092-5d8c-43ce-ad26-1a59522bd07b";
		const options = buildTenantCheckoutOptions({
			tenant: { tenantId, siteUrl: "angelsrest.online" },
			kind: "print",
			subtotalCents: 10_000,
		});

		expect(options.metadata).toEqual({
			commerceTenantSiteUrl: "angelsrest.online",
			commerceTenantId: tenantId,
		});
		expect(options.session.payment_intent_data?.metadata).toEqual(options.metadata);
	});

	it("routes print checkout through the connected account with an application fee", () => {
		const options = buildTenantCheckoutOptions({
			tenant: {
				siteUrl: "zippymiggy.com",
				tenantId: "tenant_05eb6092-5d8c-43ce-ad26-1a59522bd07b",
				stripeConnectedAccountId: "acct_1234567890TenantA",
			},
			kind: "print",
			subtotalCents: 10_000,
		});

		expect(options).toEqual({
			session: {
				payment_intent_data: {
					application_fee_amount: 500,
					metadata: {
						commerceTenantSiteUrl: "zippymiggy.com",
						commerceTenantId: "tenant_05eb6092-5d8c-43ce-ad26-1a59522bd07b",
					},
				},
			},
			metadata: {
				commerceTenantSiteUrl: "zippymiggy.com",
				commerceTenantId: "tenant_05eb6092-5d8c-43ce-ad26-1a59522bd07b",
			},
			requestOptions: { stripeAccount: "acct_1234567890TenantA" },
			platformFeeAmount: 500,
		});
	});

	it("routes service checkout through the connected account without an application fee", () => {
		const options = buildTenantCheckoutOptions({
			tenant: {
				siteUrl: "zippymiggy.com",
				tenantId: "tenant_05eb6092-5d8c-43ce-ad26-1a59522bd07b",
				stripeConnectedAccountId: "acct_1234567890TenantA",
			},
			kind: "service",
			subtotalCents: 10_000,
		});

		expect(options).toEqual({
			session: {
				payment_intent_data: {
					metadata: {
						commerceTenantSiteUrl: "zippymiggy.com",
						commerceTenantId: "tenant_05eb6092-5d8c-43ce-ad26-1a59522bd07b",
					},
				},
			},
			metadata: {
				commerceTenantSiteUrl: "zippymiggy.com",
				commerceTenantId: "tenant_05eb6092-5d8c-43ce-ad26-1a59522bd07b",
			},
			requestOptions: { stripeAccount: "acct_1234567890TenantA" },
			platformFeeAmount: 0,
		});
	});

	it.each([
		{ siteUrl: "unknown.example" },
		{ siteUrl: "client.example", stripeConnectedAccountId: "acct_1234567890TenantA" },
		{ siteUrl: "client.example", tenantId: "tenant_05eb6092-5d8c-43ce-ad26-1a59522bd07b" },
		{
			siteUrl: "client.example",
			tenantId: "tenant_05eb6092-5d8c-43ce-ad26-1a59522bd07b",
			stripeConnectedAccountId: "acct_bad",
		},
		{ siteUrl: "angelsrest.online", stripeConnectedAccountId: "acct_1234567890TenantA" },
	])(
		"never substitutes the platform account for an invalid client payment ($siteUrl)",
		(tenant) => {
			expect(() =>
				buildTenantCheckoutOptions({ tenant, kind: "service", subtotalCents: 1000 }),
			).toThrow("Payments are temporarily unavailable.");
		},
	);

	it("requests application-fee refunds only for connected-account refunds", () => {
		expect(
			buildTenantRefundOptions({
				siteUrl: "angelsrest.online",
			}),
		).toEqual({
			params: {},
			requestOptions: undefined,
		});

		expect(
			buildTenantRefundOptions({
				siteUrl: "zippymiggy.com",
				tenantId: "tenant_05eb6092-5d8c-43ce-ad26-1a59522bd07b",
				stripeConnectedAccountId: "acct_1234567890TenantA",
			}),
		).toEqual({
			params: { refund_application_fee: true },
			requestOptions: { stripeAccount: "acct_1234567890TenantA" },
		});
	});
});
