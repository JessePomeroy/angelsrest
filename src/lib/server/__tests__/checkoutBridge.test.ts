import type Stripe from "stripe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "$env/dynamic/private";
import {
	CheckoutBridgeError,
	createTenantPrintCheckoutSession,
	signCheckoutBridgeBody,
	type TenantPrintCheckoutOptions,
} from "../checkoutBridge";
import * as stripeCheckoutSession from "../stripeCheckoutSession";
import * as stripeConnect from "../stripeConnect";

const TENANT_ID = "tenant_05eb6092-5d8c-43ce-ad26-1a59522bd07b";
beforeEach(() => {
	(env as Record<string, string | undefined>).LUMAPRINTS_CHECKOUT_CAPTURE_TENANTS = JSON.stringify({
		version: 1,
		tenantIds: [TENANT_ID],
	});
});
afterEach(() => {
	delete (env as Record<string, string | undefined>).LUMAPRINTS_CHECKOUT_CAPTURE_TENANTS;
});

const SECRET = "checkout-bridge-secret";
const NOW = 1_800_000_000_000;
const ATTEMPT = "123e4567-e89b-42d3-a456-426614174000";
const HANDLE = "223e4567-e89b-42d3-a456-426614174000";
const SNAPSHOT_ITEM = {
	productKey: "catalog-product",
	revisionId: "published-revision",
	productKind: "print",
	variantKey: "archival-8x10",
	materialOptionKey: "archival-matte",
	sizeOptionKey: "8x10",
	borderOptionKey: null,
	frameOptionKey: null,
};

function makeBody(overrides: Record<string, unknown> = {}) {
	return JSON.stringify({
		siteUrl: "zippymiggy.com",
		amountCents: 10_000,
		productName: "Digital Headshot Print",
		productDescription: "Archival Matte print, 8x10 inches",
		imageUrl: "https://cdn.example/print.jpg",
		successUrl: "https://zippymiggy.com/shop/success?session_id={CHECKOUT_SESSION_ID}",
		cancelUrl: "https://zippymiggy.com/shop/cancelled",
		metadata: {
			imageUrl: "https://cdn.example/print.jpg",
			imageTitle: "Digital Headshot",
			paperSubcategoryId: "103001",
			paperWidth: "8",
			paperHeight: "10",
			paperName: "Archival Matte",
			paperSizeLabel: "8x10",
			productSlug: "digital-headshot",
		},
		...overrides,
	});
}

function snapshot(items: unknown[] = [SNAPSHOT_ITEM], catalogProvider: unknown = "convex") {
	return { schemaVersion: 1, catalogProvider, items };
}

function makeHandleBody(overrides: Record<string, unknown> = {}) {
	return makeBody({
		attempt: ATTEMPT,
		attemptStartedAt: NOW,
		checkoutSnapshot: snapshot([SNAPSHOT_ITEM], "convex"),
		...overrides,
	});
}

function makeHeaders(bodyText: string, timestamp = NOW) {
	return new Headers({
		"x-checkout-bridge-timestamp": String(timestamp),
		"x-checkout-bridge-signature": signCheckoutBridgeBody({
			bodyText,
			secret: SECRET,
			timestamp,
		}),
	});
}

function makeStripe(events?: string[]) {
	const create = vi.fn(
		async (_params: Stripe.Checkout.SessionCreateParams, _options?: Stripe.RequestOptions) => {
			events?.push("stripe");
			return { id: "cs_test_123", url: "https://stripe.test/pay" };
		},
	);
	const stripe = {
		checkout: {
			sessions: { create },
		},
	} as unknown as Stripe;
	return { stripe, create };
}

function makeReservation(events?: string[]) {
	return {
		reserve: vi.fn(async (_input: unknown) => {
			events?.push("reserve");
			return { handle: HANDLE, lumaprintsConnection: null };
		}),
		bind: vi.fn(async () => {
			events?.push("bind");
		}),
	};
}

function makeAdmission(events?: string[]) {
	return {
		begin: vi.fn(async () => {
			events?.push("admission-begin");
			return {
				site: "zippymiggy.com",
				account: "acct_1234567890TenantA",
				admissionId: "admission_123",
				handleHash: "a".repeat(64),
				requestFingerprint: "b".repeat(64),
				activeLeaseTokenHash: "c".repeat(64),
				stripeIdempotencyDigest: "d".repeat(64),
				stripeIdempotencyKey: `checkout-admission-v1:${"d".repeat(64)}`,
				hostGeneration: 1,
				admissionGeneration: 1,
				state: "active_prestripe",
			};
		}),
		markCreating: vi.fn(async () => {
			events?.push("admission-creating");
			return Math.floor(NOW / 1000) + 86_100;
		}),
		markUncertain: vi.fn(async () => {
			events?.push("admission-uncertain");
		}),
		bind: vi.fn(async () => {
			events?.push("admission-bind");
		}),
		release: vi.fn(async () => {
			events?.push("admission-release");
			return true;
		}),
	};
}

function handleOptions(
	bodyText: string,
	stripe: Stripe,
	reservationClient: NonNullable<TenantPrintCheckoutOptions["reservationClient"]>,
	overrides: Partial<TenantPrintCheckoutOptions> = {},
): TenantPrintCheckoutOptions {
	return {
		bodyText,
		headers: makeHeaders(bodyText),
		stripe,
		tenant: {
			tenantId: TENANT_ID,
			siteUrl: "zippymiggy.com",
			stripeConnectedAccountId: "acct_1234567890TenantA",
		},
		secrets: [SECRET],
		allowedRedirectOrigins: ["https://zippymiggy.com"],
		snapshotMode: "handle-v2",
		globalSnapshotMode: "handle-v2",
		reservationClient,
		admissionClient: makeAdmission(),
		verifyReadiness: vi.fn().mockResolvedValue(undefined),
		now: NOW,
		...overrides,
	};
}

describe("checkout bridge", () => {
	it.each([
		["print", 500],
		["print_set", 500],
		["digital_download", 0],
		["postcard", 0],
		["tapestry", 0],
		["merchandise", 0],
	] as const)("charges the print-only fee for signed %s snapshots", async (productKind, fee) => {
		const bodyText = makeHandleBody({
			checkoutSnapshot: snapshot([{ ...SNAPSHOT_ITEM, productKind }]),
		});
		const { stripe, create } = makeStripe();
		const result = await createTenantPrintCheckoutSession(
			handleOptions(bodyText, stripe, makeReservation()),
		);
		expect(result.platformFeeAmount).toBe(fee);
		expect(create.mock.calls[0]?.[0].payment_intent_data?.application_fee_amount).toBe(
			fee || undefined,
		);
		expect(create.mock.calls[0]?.[0].line_items?.[0]?.price_data?.unit_amount).toBe(10_000);
		expect(create.mock.calls[0]?.[1]?.stripeAccount).toBe("acct_1234567890TenantA");
	});

	it("requires the host's pinned identity before reservation, then permits the matching client", async () => {
		const runtimeEnv = env as Record<string, string | undefined>;
		const previous = runtimeEnv.NEW_ORDER_CHECKOUT_CONTROL;
		const tenantId = "tenant_05eb6092-5d8c-43ce-ad26-1a59522bd07b";
		runtimeEnv.NEW_ORDER_CHECKOUT_CONTROL = JSON.stringify({
			version: 2,
			tenants: [{ siteUrl: "zippymiggy.com", tenantId, state: "open", generation: 1 }],
		});
		try {
			const reservation = makeReservation();
			const { stripe, create } = makeStripe();
			const options = handleOptions(makeHandleBody(), stripe, reservation);
			for (const wrong of [undefined, "tenant_05eb6092-5d8c-43ce-ad26-1a59522bd07c"]) {
				await expect(
					createTenantPrintCheckoutSession({
						...options,
						tenant: { ...options.tenant, tenantId: wrong },
					}),
				).rejects.toThrow("New order Checkout is closed");
			}
			expect(reservation.reserve).not.toHaveBeenCalled();
			expect(create).not.toHaveBeenCalled();
			await expect(
				createTenantPrintCheckoutSession({ ...options, tenant: { ...options.tenant, tenantId } }),
			).resolves.toMatchObject({ url: "https://stripe.test/pay" });
			expect(reservation.reserve).toHaveBeenCalledWith(expect.objectContaining({ tenantId }));
		} finally {
			runtimeEnv.NEW_ORDER_CHECKOUT_CONTROL = previous;
		}
	});

	it("fails a signed tenant request closed before reservation or Stripe", async () => {
		const runtimeEnv = env as Record<string, string | undefined>;
		const previous = runtimeEnv.NEW_ORDER_CHECKOUT_CONTROL;
		runtimeEnv.NEW_ORDER_CHECKOUT_CONTROL = JSON.stringify({
			version: 1,
			tenants: [
				{ siteUrl: "angelsrest.online", state: "open", generation: 1 },
				{ siteUrl: "zippymiggy.com", state: "closed", generation: 2 },
			],
		});
		try {
			const bodyText = makeHandleBody();
			const reservationClient = makeReservation();
			const { stripe, create } = makeStripe();
			await expect(
				createTenantPrintCheckoutSession(handleOptions(bodyText, stripe, reservationClient)),
			).rejects.toThrow("New order Checkout is closed");
			expect(reservationClient.reserve).not.toHaveBeenCalled();
			expect(create).not.toHaveBeenCalled();
		} finally {
			runtimeEnv.NEW_ORDER_CHECKOUT_CONTROL = previous;
		}
	});

	it("rejects an unadmitted legacy request before Stripe", async () => {
		const bodyText = makeBody();
		const { stripe, create } = makeStripe();

		await expect(
			createTenantPrintCheckoutSession({
				bodyText,
				headers: makeHeaders(bodyText),
				stripe,
				tenant: {
					siteUrl: "zippymiggy.com",
					stripeConnectedAccountId: "acct_123",
				},
				secrets: [SECRET],
				allowedRedirectOrigins: ["https://zippymiggy.com"],
				now: NOW,
			}),
		).rejects.toMatchObject(new CheckoutBridgeError(503, "Checkout protocol is unavailable"));
		expect(create).not.toHaveBeenCalled();
	});

	it("rejects an unavailable protocol before constructing tenant or Stripe checkout options", async () => {
		const bodyText = makeBody();
		const reservationClient = makeReservation();
		const admissionClient = makeAdmission();
		const abuseGate = vi.fn();
		const { stripe, create } = makeStripe();
		const tenantOptions = vi.spyOn(stripeConnect, "buildTenantProductCheckoutOptions");
		const lineItem = vi.spyOn(stripeCheckoutSession, "buildCheckoutLineItem");
		try {
			await expect(
				createTenantPrintCheckoutSession(
					handleOptions(bodyText, stripe, reservationClient, {
						snapshotMode: undefined,
						admissionClient,
						abuseGate,
					}),
				),
			).rejects.toMatchObject(new CheckoutBridgeError(503, "Checkout protocol is unavailable"));
			expect(tenantOptions).not.toHaveBeenCalled();
			expect(lineItem).not.toHaveBeenCalled();
			expect(abuseGate).not.toHaveBeenCalled();
			expect(reservationClient.reserve).not.toHaveBeenCalled();
			expect(admissionClient.begin).not.toHaveBeenCalled();
			expect(create).not.toHaveBeenCalled();
		} finally {
			tenantOptions.mockRestore();
			lineItem.mockRestore();
		}
	});

	it("does not validate unreachable server tenant checkout options for an unavailable protocol", async () => {
		const bodyText = makeBody();
		const { stripe, create } = makeStripe();
		await expect(
			createTenantPrintCheckoutSession(
				handleOptions(bodyText, stripe, makeReservation(), {
					snapshotMode: undefined,
					tenant: { siteUrl: "zippymiggy.com", tenantId: "invalid-server-tenant-id" },
				}),
			),
		).rejects.toMatchObject(new CheckoutBridgeError(503, "Checkout protocol is unavailable"));
		expect(create).not.toHaveBeenCalled();
	});

	it.each([
		["malformed JSON", "{", "Invalid JSON body"],
		["non-object JSON", "[]", "Invalid checkout request"],
		["amount before metadata", makeBody({ amountCents: 0, metadata: null }), "Invalid amountCents"],
		[
			"metadata before tenant mismatch",
			makeBody({ metadata: { siteUrl: "forged" }, siteUrl: "other-client.com" }),
			"Reserved checkout metadata is not allowed",
		],
		[
			"tenant mismatch before redirect",
			makeBody({ siteUrl: "other-client.com", successUrl: "https://attacker.example" }),
			"Tenant siteUrl mismatch",
		],
	] as const)(
		"preserves unavailable-protocol validation order: %s",
		async (_label, bodyText, message) => {
			const { stripe, create } = makeStripe();
			await expect(
				createTenantPrintCheckoutSession(
					handleOptions(bodyText, stripe, makeReservation(), { snapshotMode: undefined }),
				),
			).rejects.toMatchObject(new CheckoutBridgeError(400, message));
			expect(create).not.toHaveBeenCalled();
		},
	);

	it("rejects a missing signature", async () => {
		const { stripe } = makeStripe();

		await expect(
			createTenantPrintCheckoutSession({
				bodyText: makeBody(),
				headers: new Headers(),
				stripe,
				tenant: { siteUrl: "zippymiggy.com" },
				secrets: [SECRET],
				allowedRedirectOrigins: ["https://zippymiggy.com"],
				now: NOW,
			}),
		).rejects.toMatchObject(new CheckoutBridgeError(401, "Missing checkout bridge signature"));
	});

	it("rejects an expired signature", async () => {
		const bodyText = makeBody();
		const { stripe } = makeStripe();
		const oldTimestamp = NOW - 301_000;

		await expect(
			createTenantPrintCheckoutSession({
				bodyText,
				headers: makeHeaders(bodyText, oldTimestamp),
				stripe,
				tenant: { siteUrl: "zippymiggy.com" },
				secrets: [SECRET],
				allowedRedirectOrigins: ["https://zippymiggy.com"],
				now: NOW,
			}),
		).rejects.toMatchObject(new CheckoutBridgeError(401, "Expired checkout bridge signature"));
	});

	it("rejects a body signed for a different payload", async () => {
		const signedBody = makeBody();
		const tamperedBody = makeBody({ amountCents: 20_000 });
		const { stripe } = makeStripe();

		await expect(
			createTenantPrintCheckoutSession({
				bodyText: tamperedBody,
				headers: makeHeaders(signedBody),
				stripe,
				tenant: { siteUrl: "zippymiggy.com" },
				secrets: [SECRET],
				allowedRedirectOrigins: ["https://zippymiggy.com"],
				now: NOW,
			}),
		).rejects.toMatchObject(new CheckoutBridgeError(401, "Invalid checkout bridge signature"));
	});

	it("rejects siteUrl mismatches after signature verification", async () => {
		const bodyText = makeBody({ siteUrl: "other-client.com" });
		const { stripe } = makeStripe();

		await expect(
			createTenantPrintCheckoutSession({
				bodyText,
				headers: makeHeaders(bodyText),
				stripe,
				tenant: { siteUrl: "zippymiggy.com" },
				secrets: [SECRET],
				allowedRedirectOrigins: ["https://zippymiggy.com"],
				now: NOW,
			}),
		).rejects.toMatchObject(new CheckoutBridgeError(400, "Tenant siteUrl mismatch"));
	});

	it.each(["type", "siteUrl", "invoiceId", "checkoutSnapshotVersion"])(
		"rejects caller-controlled reserved metadata key %s before Stripe",
		async (key) => {
			const bodyText = makeBody({ metadata: { [key]: "platform_subscription" } });
			const { stripe, create } = makeStripe();

			await expect(
				createTenantPrintCheckoutSession({
					bodyText,
					headers: makeHeaders(bodyText),
					stripe,
					tenant: { siteUrl: "zippymiggy.com" },
					secrets: [SECRET],
					allowedRedirectOrigins: ["https://zippymiggy.com"],
					now: NOW,
				}),
			).rejects.toMatchObject(
				new CheckoutBridgeError(400, "Reserved checkout metadata is not allowed"),
			);
			expect(create).not.toHaveBeenCalled();
		},
	);

	it("accepts either bounded tenant secret during rotation", async () => {
		const bodyText = makeHandleBody();
		const reservationClient = makeReservation();
		const { stripe } = makeStripe();

		await expect(
			createTenantPrintCheckoutSession(
				handleOptions(bodyText, stripe, reservationClient, {
					secrets: ["new-tenant-secret".repeat(2), SECRET],
				}),
			),
		).resolves.toMatchObject({ sessionId: "cs_test_123" });
	});

	it("rejects a signature that belongs to another tenant", async () => {
		const bodyText = makeBody();
		const { stripe } = makeStripe();

		await expect(
			createTenantPrintCheckoutSession({
				bodyText,
				headers: makeHeaders(bodyText),
				stripe,
				tenant: { siteUrl: "zippymiggy.com" },
				secrets: ["other-tenant-secret".repeat(2)],
				allowedRedirectOrigins: ["https://zippymiggy.com"],
				now: NOW,
			}),
		).rejects.toMatchObject(new CheckoutBridgeError(401, "Invalid checkout bridge signature"));
	});

	it.each(["successUrl", "cancelUrl"])("rejects an unlisted %s origin", async (field) => {
		const bodyText = makeBody({ [field]: "https://attacker.example/checkout" });
		const { stripe, create } = makeStripe();

		await expect(
			createTenantPrintCheckoutSession({
				bodyText,
				headers: makeHeaders(bodyText),
				stripe,
				tenant: { siteUrl: "zippymiggy.com" },
				secrets: [SECRET],
				allowedRedirectOrigins: ["https://zippymiggy.com"],
				now: NOW,
			}),
		).rejects.toMatchObject(new CheckoutBridgeError(400, `Disallowed ${field} origin`));
		expect(create).not.toHaveBeenCalled();
	});

	it("rejects legacy protocol even when ignored handle fields are malformed", async () => {
		const bodyText = makeBody({ attempt: "bad", checkoutSnapshot: { extra: "ignored" } });
		const reservationClient = makeReservation();
		const { stripe, create } = makeStripe();
		await expect(
			createTenantPrintCheckoutSession({
				bodyText,
				headers: makeHeaders(bodyText),
				stripe,
				tenant: { siteUrl: "zippymiggy.com", stripeConnectedAccountId: "acct_123" },
				secrets: [SECRET],
				allowedRedirectOrigins: ["https://zippymiggy.com"],
				reservationClient,
				now: NOW,
			}),
		).rejects.toMatchObject(new CheckoutBridgeError(503, "Checkout protocol is unavailable"));
		expect(create).not.toHaveBeenCalled();
		expect(reservationClient.reserve).not.toHaveBeenCalled();
	});

	it.each([
		["absent", undefined],
		["empty", ""],
		["invalid", "HANDLE-V2"],
	] as const)("rejects when the global handle gate is %s", async (_label, mode) => {
		const bodyText = makeHandleBody();
		const reservationClient = makeReservation();
		const { stripe, create } = makeStripe();
		await expect(
			createTenantPrintCheckoutSession(
				handleOptions(bodyText, stripe, reservationClient, { globalSnapshotMode: mode }),
			),
		).rejects.toMatchObject(new CheckoutBridgeError(503, "Checkout protocol is unavailable"));
		expect(create).not.toHaveBeenCalled();
		expect(reservationClient.reserve).not.toHaveBeenCalled();
	});

	it("rejects when the tenant handle gate is absent", async () => {
		const bodyText = makeHandleBody();
		const reservationClient = makeReservation();
		const { stripe, create } = makeStripe();
		await expect(
			createTenantPrintCheckoutSession(
				handleOptions(bodyText, stripe, reservationClient, { snapshotMode: undefined }),
			),
		).rejects.toMatchObject(new CheckoutBridgeError(503, "Checkout protocol is unavailable"));
		expect(create).not.toHaveBeenCalled();
		expect(reservationClient.reserve).not.toHaveBeenCalled();
	});

	it("uses handle mode only when both global and tenant gates are exact", async () => {
		const publicOrigin = "https://reflecting-pool.vercel.app";
		const bodyText = makeHandleBody({
			successUrl: `${publicOrigin}/shop/success?session_id={CHECKOUT_SESSION_ID}`,
			cancelUrl: `${publicOrigin}/shop/cancelled`,
		});
		const events: string[] = [];
		const reservationClient = makeReservation(events);
		const { stripe, create } = makeStripe(events);
		const result = await createTenantPrintCheckoutSession(
			handleOptions(bodyText, stripe, reservationClient, {
				allowedRedirectOrigins: [publicOrigin],
				admissionClient: makeAdmission(events),
				abuseGate: () => {
					events.push("gate");
				},
			}),
		);
		expect(events).toEqual([
			"gate",
			"reserve",
			"admission-begin",
			"admission-creating",
			"stripe",
			"admission-bind",
		]);
		expect(result).toEqual({
			sessionId: "cs_test_123",
			url: "https://stripe.test/pay",
			platformFeeAmount: 500,
		});
		expect(reservationClient.reserve).toHaveBeenCalledWith({
			tenantId: TENANT_ID,
			printInputVersion: 1,
			lumaprintsConnectionVersion: 1,
			site: "zippymiggy.com",
			attempt: ATTEMPT,
			account: "acct_1234567890TenantA",
			catalogProvider: "convex",
			items: [SNAPSHOT_ITEM],
		});
		const params = create.mock.calls[0]?.[0] as Stripe.Checkout.SessionCreateParams;
		expect(params.metadata).toEqual({
			checkoutSnapshotVersion: "2",
			checkoutSnapshotHandle: HANDLE,
			printInputVersion: "1",
			commerceTenantId: TENANT_ID,
			checkoutAdmissionVersion: "1",
			checkoutAdmissionHandleHash: "a".repeat(64),
			commerceTenantSiteUrl: "zippymiggy.com",
		});
		expect(params.line_items?.[0]?.price_data).toMatchObject({
			unit_amount: 10_000,
			product_data: {
				name: "Digital Headshot Print",
				description: "Archival Matte print, 8x10 inches",
				images: ["https://cdn.example/print.jpg"],
			},
		});
	});

	it("decodes the exact signed handle body once", async () => {
		const bodyText = `\n${makeHandleBody()}\n`;
		const { stripe } = makeStripe();
		const options = handleOptions(bodyText, stripe, makeReservation());
		const parse = vi.spyOn(JSON, "parse");
		try {
			await expect(createTenantPrintCheckoutSession(options)).resolves.toMatchObject({
				sessionId: "cs_test_123",
			});
			expect(parse.mock.calls.filter(([text]) => text === bodyText)).toHaveLength(1);
		} finally {
			parse.mockRestore();
		}
	});

	it.each([
		[
			"size before exact keys",
			{ extra: "x".repeat(64 * 1024) },
			400,
			"Checkout request is too large",
		],
		["exact keys before attempt", { extra: true, attempt: "bad" }, 400, "Invalid checkout request"],
		[
			"attempt before snapshot",
			{ attempt: "bad", checkoutSnapshot: null },
			409,
			"Checkout attempt rejected",
		],
		[
			"snapshot before amount",
			{ checkoutSnapshot: null, amountCents: 0 },
			400,
			"Invalid checkout snapshot",
		],
		["amount before metadata", { amountCents: 0, metadata: null }, 400, "Invalid amountCents"],
		[
			"metadata before title bounds",
			{ metadata: null, productName: "x".repeat(501) },
			400,
			"Missing metadata",
		],
		["amount ceiling", { amountCents: 100_000_000 }, 400, "Invalid checkout request"],
	] as const)(
		"preserves active validation order: %s",
		async (_label, overrides, status, message) => {
			const bodyText = makeHandleBody(overrides);
			const reservationClient = makeReservation();
			const { stripe, create } = makeStripe();
			await expect(
				createTenantPrintCheckoutSession(handleOptions(bodyText, stripe, reservationClient)),
			).rejects.toMatchObject(new CheckoutBridgeError(status, message));
			expect(reservationClient.reserve).not.toHaveBeenCalled();
			expect(create).not.toHaveBeenCalled();
		},
	);

	it.each([
		[
			{ siteUrl: "zippymiggy.com", stripeConnectedAccountId: "acct_short" },
			"Invalid checkout tenant account",
		],
		[
			{ siteUrl: "zippymiggy.com", tenantId: "invalid-server-tenant-id" },
			"Invalid commerce tenantId",
		],
	])("retains active server tenant validation for %j", async (tenant, message) => {
		const bodyText = makeHandleBody();
		const reservationClient = makeReservation();
		const { stripe, create } = makeStripe();
		await expect(
			createTenantPrintCheckoutSession(
				handleOptions(bodyText, stripe, reservationClient, { tenant }),
			),
		).rejects.toThrow(message);
		expect(reservationClient.reserve).not.toHaveBeenCalled();
		expect(create).not.toHaveBeenCalled();
	});

	it.each([
		["extra request field", { extra: true }],
		["oversized title", { productName: "x".repeat(501) }],
		["malformed attempt", { attempt: "bad" }],
		["malformed attempt time", { attemptStartedAt: String(NOW) }],
		["stale attempt", { attemptStartedAt: NOW - 86_100_000 }],
		["future attempt", { attemptStartedAt: NOW + 301_000 }],
		["unsupported provider", { checkoutSnapshot: snapshot([SNAPSHOT_ITEM], "shadow") }],
		[
			"unsupported kind",
			{ checkoutSnapshot: snapshot([{ ...SNAPSHOT_ITEM, productKind: "book" }]) },
		],
		[
			"non-string kind",
			{ checkoutSnapshot: snapshot([{ ...SNAPSHOT_ITEM, productKind: ["print"] }]) },
		],
		["missing item", { checkoutSnapshot: snapshot([]) }],
		["multiple items", { checkoutSnapshot: snapshot([SNAPSHOT_ITEM, SNAPSHOT_ITEM]) }],
		[
			"oversized item",
			{ checkoutSnapshot: snapshot([{ ...SNAPSHOT_ITEM, productKey: "x".repeat(129) }]) },
		],
	] as const)("rejects %s before reservation and Stripe", async (_label, overrides) => {
		const bodyText = makeHandleBody(overrides);
		const reservationClient = makeReservation();
		const { stripe, create } = makeStripe();
		await expect(
			createTenantPrintCheckoutSession(handleOptions(bodyText, stripe, reservationClient)),
		).rejects.toBeInstanceOf(Error);
		expect(reservationClient.reserve).not.toHaveBeenCalled();
		expect(create).not.toHaveBeenCalled();
	});

	it("withholds Stripe after reserve failure and the URL after admission bind failure", async () => {
		const bodyText = makeHandleBody();
		const { stripe, create } = makeStripe();
		await expect(
			createTenantPrintCheckoutSession(
				handleOptions(bodyText, stripe, {
					reserve: vi.fn().mockRejectedValue(new Error("reserve failed")),
					bind: vi.fn(),
				}),
			),
		).rejects.toThrow("reserve failed");
		expect(create).not.toHaveBeenCalled();
		await expect(
			createTenantPrintCheckoutSession(
				handleOptions(
					bodyText,
					stripe,
					{
						reserve: vi.fn().mockResolvedValue({ handle: HANDLE, lumaprintsConnection: null }),
						bind: vi.fn(),
					},
					{
						admissionClient: {
							...makeAdmission(),
							bind: vi.fn().mockRejectedValue(new Error("bind failed")),
						},
					},
				),
			),
		).rejects.toThrow("bind failed");
		expect(create).toHaveBeenCalledOnce();
	});

	it("conflicts when one signed attempt changes snapshot identity", async () => {
		let reserved = "";
		const reservationClient = makeReservation();
		reservationClient.reserve.mockImplementation(async (input) => {
			const candidate = JSON.stringify(input);
			if (reserved && candidate !== reserved) throw new Error("snapshot conflict");
			reserved = candidate;
			return { handle: HANDLE, lumaprintsConnection: null };
		});
		const { stripe, create } = makeStripe();
		const first = makeHandleBody();
		await createTenantPrintCheckoutSession(handleOptions(first, stripe, reservationClient));
		const changed = makeHandleBody({
			checkoutSnapshot: snapshot([{ ...SNAPSHOT_ITEM, revisionId: "changed-revision" }], "convex"),
		});
		await expect(
			createTenantPrintCheckoutSession(handleOptions(changed, stripe, reservationClient)),
		).rejects.toThrow("snapshot conflict");
		expect(create).toHaveBeenCalledOnce();
	});

	it("replays one signed attempt with the same expiry and Stripe idempotency", async () => {
		const bodyText = makeHandleBody();
		const reservationClient = makeReservation();
		const { stripe, create } = makeStripe();
		const options = handleOptions(bodyText, stripe, reservationClient);
		await createTenantPrintCheckoutSession(options);
		await createTenantPrintCheckoutSession(options);
		const calls = create.mock.calls;
		expect(calls).toHaveLength(2);
		expect(calls[0]?.[0].expires_at).toEqual(expect.any(Number));
		expect(calls[0]?.[1]?.idempotencyKey).toEqual(expect.any(String));
		expect(calls[0]?.[0].expires_at).toBe(calls[1]?.[0].expires_at);
		expect(calls[0]?.[1]?.idempotencyKey).toBe(calls[1]?.[1]?.idempotencyKey);
		expect(reservationClient.reserve.mock.calls[0]).toEqual(
			reservationClient.reserve.mock.calls[1],
		);
	});
});

describe("signed tenant basket bridge", () => {
	const cartBody = (overrides: Record<string, unknown> = {}) =>
		JSON.stringify({
			siteUrl: "zippymiggy.com",
			attempt: ATTEMPT,
			attemptStartedAt: NOW,
			successUrl: "https://zippymiggy.com/cart?checkout=returned",
			cancelUrl: "https://zippymiggy.com/cart?checkout=cancelled",
			items: [
				{
					selection: SNAPSHOT_ITEM,
					quantity: 2,
					unitAmountCents: 10_000,
					name: "First print",
					imageUrl: "https://media.example/first.webp",
				},
				{
					selection: {
						...SNAPSHOT_ITEM,
						productKey: "second-product",
						variantKey: "second-variant",
					},
					quantity: 3,
					unitAmountCents: 20_000,
					name: "Second print",
					imageUrl: null,
				},
			],
			...overrides,
		});
	it("keeps separate catalog snapshots, quantities and the authoritative financial intent", async () => {
		const { createTenantCartCheckoutSession } = await import("../tenantCartCheckout");
		const { stripe, create } = makeStripe();
		const reservation = makeReservation();
		const options = handleOptions(cartBody(), stripe, reservation);
		const result = await createTenantCartCheckoutSession(options);
		expect(result.platformFeeAmount).toBe(4000);
		expect(create.mock.calls[0][0].line_items?.map((item) => item.quantity)).toEqual([2, 3]);
		expect(reservation.reserve).toHaveBeenCalledOnce();
		expect(JSON.stringify(reservation.reserve.mock.calls[0])).toContain("second-product");
	});
	it("rejects tampering, foreign tenants, redirects and invalid quantities before Stripe", async () => {
		const { createTenantCartCheckoutSession } = await import("../tenantCartCheckout");
		for (const bodyText of [
			cartBody({ siteUrl: "foreign.example" }),
			cartBody({ successUrl: "https://foreign.example/cart" }),
			cartBody({ items: [] }),
			cartBody({
				items: [
					{
						selection: SNAPSHOT_ITEM,
						quantity: 21,
						unitAmountCents: 10_000,
						name: "print",
						imageUrl: null,
					},
				],
			}),
			cartBody({ metadata: { siteUrl: "foreign.example" } }),
		]) {
			const { stripe, create } = makeStripe();
			await expect(
				createTenantCartCheckoutSession(handleOptions(bodyText, stripe, makeReservation())),
			).rejects.toBeInstanceOf(CheckoutBridgeError);
			expect(create).not.toHaveBeenCalled();
		}
		const { stripe, create } = makeStripe();
		const options = handleOptions(cartBody(), stripe, makeReservation());
		options.headers.set("x-checkout-bridge-signature", "0".repeat(64));
		await expect(createTenantCartCheckoutSession(options)).rejects.toBeInstanceOf(
			CheckoutBridgeError,
		);
		expect(create).not.toHaveBeenCalled();
	});
	it("retains closed protocol and financial authority rejection", async () => {
		const { createTenantCartCheckoutSession } = await import("../tenantCartCheckout");
		const { stripe, create } = makeStripe();
		const reservation = makeReservation();
		await expect(
			createTenantCartCheckoutSession(
				handleOptions(cartBody(), stripe, reservation, { snapshotMode: undefined }),
			),
		).rejects.toMatchObject({ status: 503 });
		const options = handleOptions(cartBody(), stripe, reservation);
		if (!options.admissionClient) throw new Error("Missing admission test client");
		vi.mocked(options.admissionClient.begin).mockRejectedValueOnce(
			new Error("Frozen price does not match"),
		);
		await expect(createTenantCartCheckoutSession(options)).rejects.toThrow();
		expect(create).not.toHaveBeenCalled();
	});
});

describe("tenant basket limits and definite retry outcome", () => {
	it("rejects nine-digit totals before reserving or creating a payment", async () => {
		const { parseTenantCart } = await import("../tenantCartCheckout");
		const body = {
			siteUrl: "zippymiggy.com",
			attempt: ATTEMPT,
			attemptStartedAt: NOW,
			successUrl: "https://zippymiggy.com/cart",
			cancelUrl: "https://zippymiggy.com/cart",
			items: [
				{
					selection: SNAPSHOT_ITEM,
					quantity: 1,
					unitAmountCents: 99_999_999,
					name: "Print",
					imageUrl: null,
				},
			],
		};
		expect(parseTenantCart(JSON.stringify(body), NOW).items[0].unitAmountCents).toBe(99_999_999);
		body.items[0].unitAmountCents = 100_000_000;
		expect(() => parseTenantCart(JSON.stringify(body), NOW)).toThrow();
		body.items[0].unitAmountCents = 50_000_000;
		body.items[0].quantity = 2;
		expect(() => parseTenantCart(JSON.stringify(body), NOW)).toThrow();
	});
	it("marks only durable no-session rejections as safe for an explicit new attempt", async () => {
		const { stripe, create } = makeStripe();
		const options = handleOptions(makeHandleBody(), stripe, makeReservation());
		const permit = await makeAdmission().begin();
		if (!options.admissionClient) throw new Error("Missing admission test client");
		vi.mocked(options.admissionClient.begin).mockResolvedValueOnce({
			...permit,
			state: "released_definite_no_session",
		});
		await expect(createTenantPrintCheckoutSession(options)).rejects.toMatchObject({
			status: 409,
			body: { details: { attemptState: "released_definite_no_session" } },
		});
		expect(create).not.toHaveBeenCalled();
	});
});
