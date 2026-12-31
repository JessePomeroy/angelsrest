import type Stripe from "stripe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	convex: { query: vi.fn(), mutation: vi.fn() },
	getLumaPrintsClient: vi.fn(),
	logStructured: vi.fn(),
	process: vi.fn(),
	getResend: vi.fn(),
	resend: {},
	stripe: {},
	verify: vi.fn(),
	env: {
		ORDER_PRODUCERS_STATE: "open",
		STRIPE_CONNECT_WEBHOOK_SECRET: "connect-secret",
		STRIPE_WEBHOOK_SECRET: "platform-secret",
		WEBHOOK_SECRET: "webhook-secret",
	} as Record<string, string | undefined>,
}));

vi.mock("$env/dynamic/private", () => ({ env: mocks.env }));
vi.mock("$lib/server/convexClient", () => ({ getConvex: () => mocks.convex }));
vi.mock("$lib/server/logger", () => ({ logStructured: mocks.logStructured }));
vi.mock("$lib/server/lumaprints", () => ({
	createOrderLumaPrintsClient: mocks.getLumaPrintsClient,
}));
vi.mock("$lib/server/orderIntake", () => ({ processStripeWebhookEvent: mocks.process }));
vi.mock("$lib/server/resendClient", () => ({ getResend: mocks.getResend }));
vi.mock("$lib/server/stripeClient", () => ({ getStripe: () => mocks.stripe }));
vi.mock("$lib/server/stripeWebhook", () => ({ verifyStripeWebhookWithRole: mocks.verify }));

function event(overrides: Record<string, unknown> = {}): Stripe.Event {
	return {
		id: "evt_test_123",
		type: "checkout.session.completed",
		data: { object: { id: "cs_test_123", metadata: {}, mode: "payment" } },
		...overrides,
	} as Stripe.Event;
}

function request() {
	return new Request("http://localhost/api/webhooks/stripe", {
		method: "POST",
		body: "{}",
	});
}

describe("Stripe webhook route", () => {
	afterEach(() => vi.useRealTimers());
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.env.ORDER_PRODUCERS_STATE = "open";
		mocks.env.STRIPE_CONNECT_WEBHOOK_SECRET = "connect-secret";
		mocks.env.STRIPE_WEBHOOK_SECRET = "platform-secret";
		mocks.env.WEBHOOK_SECRET = "webhook-secret";
		mocks.convex.query.mockResolvedValue(null);
		mocks.convex.mutation.mockReset().mockResolvedValue({ kind: "synchronous" });
		delete mocks.env.COMMERCE_INTAKE_ENABLED;
		mocks.getResend.mockReturnValue(mocks.resend);
		mocks.verify.mockResolvedValue({ event: event(), role: "your-account" });
	});

	it("verifies the labeled Your-account role and delegates one event", async () => {
		const { POST } = await import("../+server");
		const webhookRequest = request();
		const response = await POST({ request: webhookRequest } as Parameters<typeof POST>[0]);

		expect(mocks.verify).toHaveBeenCalledWith(
			webhookRequest,
			mocks.stripe,
			[
				{ role: "your-account", secret: "platform-secret" },
				{ role: "connected-accounts", secret: "connect-secret" },
			],
			"Commerce webhook",
		);
		expect(mocks.process).toHaveBeenCalledWith(
			event(),
			{
				stripe: mocks.stripe,
				resend: mocks.resend,
				convex: mocks.convex,
				getLumaPrintsClient: mocks.getLumaPrintsClient,
			},
			"your-account",
		);
		expect(await response.json()).toEqual({ received: true });
	});

	it.each([
		["missing", undefined],
		["explicit closed", "closed"],
		["invalid", "true"],
		["malformed", " open "],
		["unknown", "paused"],
	] as const)(
		"verifies but rejects order-producing intake for %s state before downstream effects",
		async (_label, state) => {
			mocks.env.ORDER_PRODUCERS_STATE = state;
			const verifiedEvent = event();
			mocks.verify.mockResolvedValue({ event: verifiedEvent, role: "your-account" });
			const { POST } = await import("../+server");
			const webhookRequest = request();

			await expect(
				POST({ request: webhookRequest } as Parameters<typeof POST>[0]),
			).rejects.toMatchObject({
				status: 503,
				body: { message: "Order intake is closed" },
			});
			expect(mocks.verify).toHaveBeenCalledOnce();
			expect(mocks.convex.query).toHaveBeenCalledOnce();
			expect(mocks.process).not.toHaveBeenCalled();
			expect(mocks.getResend).not.toHaveBeenCalled();
			expect(mocks.getLumaPrintsClient).not.toHaveBeenCalled();
		},
	);

	it("acknowledges an existing-order replay while producers are closed", async () => {
		mocks.env.ORDER_PRODUCERS_STATE = "closed";
		mocks.convex.query.mockResolvedValue({ source: "order", siteUrl: "tenant.example" });
		const verifiedEvent = event();
		mocks.verify.mockResolvedValue({ event: verifiedEvent, role: "your-account" });
		const { POST } = await import("../+server");

		const response = await POST({ request: request() } as Parameters<typeof POST>[0]);

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ received: true });
		expect(mocks.convex.query).toHaveBeenCalledWith(expect.anything(), {
			stripeSessionId: "cs_test_123",
			webhookSecret: "webhook-secret",
		});
		expect(mocks.process).not.toHaveBeenCalled();
		expect(mocks.getResend).not.toHaveBeenCalled();
		expect(mocks.getLumaPrintsClient).not.toHaveBeenCalled();
	});

	it("rejects a malformed explicit tenant ID instead of treating it as legacy", async () => {
		mocks.env.ORDER_PRODUCERS_STATE = "closed";
		mocks.verify.mockResolvedValue({
			event: event({
				data: {
					object: {
						id: "cs_test_123",
						metadata: { commerceTenantId: "not-a-tenant-id" },
						mode: "payment",
					},
				},
			}),
			role: "your-account",
		});
		const { POST } = await import("../+server");

		await expect(POST({ request: request() } as Parameters<typeof POST>[0])).rejects.toMatchObject({
			status: 400,
			body: { message: "Checkout tenant identity is invalid" },
		});
		expect(mocks.convex.query).not.toHaveBeenCalled();
		expect(mocks.process).not.toHaveBeenCalled();
	});

	it("acknowledges a retired-order replay while producers are closed", async () => {
		mocks.env.ORDER_PRODUCERS_STATE = "closed";
		mocks.convex.query.mockResolvedValue({ source: "retired", siteUrl: "tenant.example" });
		const { POST } = await import("../+server");

		const response = await POST({ request: request() } as Parameters<typeof POST>[0]);

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ received: true });
		expect(mocks.convex.query).toHaveBeenCalledOnce();
		expect(mocks.process).not.toHaveBeenCalled();
		expect(mocks.getResend).not.toHaveBeenCalled();
		expect(mocks.getLumaPrintsClient).not.toHaveBeenCalled();
	});

	it.each([
		[
			"invoice completion",
			event({
				data: {
					object: {
						id: "cs_invoice_123",
						metadata: { type: "invoice_payment" },
						mode: "payment",
					},
				},
			}),
		],
		[
			"platform subscription completion",
			event({
				data: {
					object: {
						id: "cs_subscription_123",
						metadata: { type: "platform_subscription" },
						mode: "subscription",
					},
				},
			}),
		],
		[
			"payment failure",
			event({ type: "payment_intent.payment_failed", data: { object: { id: "pi_123" } } }),
		],
		["refund update", event({ type: "refund.updated", data: { object: { id: "re_123" } } })],
		["unsupported event", event({ type: "customer.created", data: { object: {} } })],
	] as const)(
		"keeps safe non-order %s intake active while producers are closed",
		async (_label, safeEvent) => {
			mocks.env.ORDER_PRODUCERS_STATE = undefined;
			mocks.verify.mockResolvedValue({ event: safeEvent, role: "your-account" });
			const { POST } = await import("../+server");

			const response = await POST({ request: request() } as Parameters<typeof POST>[0]);

			expect(response.status).toBe(200);
			expect(mocks.process).toHaveBeenCalledWith(safeEvent, expect.anything(), "your-account");
		},
	);

	it("delegates a connected-account event only for the connected role", async () => {
		const connectedEvent = event({ account: "acct_connected" });
		mocks.verify.mockResolvedValue({ event: connectedEvent, role: "connected-accounts" });
		const { POST } = await import("../+server");

		const response = await POST({ request: request() } as Parameters<typeof POST>[0]);

		expect(response.status).toBe(200);
		expect(mocks.process).toHaveBeenCalledWith(
			connectedEvent,
			expect.anything(),
			"connected-accounts",
		);
		expect(mocks.logStructured).not.toHaveBeenCalledWith(
			expect.objectContaining({ event: "webhook.commerce_scope_rejected" }),
		);
	});

	it("forwards the verified Your-account role for a platform context", async () => {
		const contextEvent = event({ context: "acct_1234567890abcdef" });
		mocks.verify.mockResolvedValue({ event: contextEvent, role: "your-account" });
		const { POST } = await import("../+server");

		await POST({ request: request() } as Parameters<typeof POST>[0]);

		expect(mocks.process).toHaveBeenCalledWith(contextEvent, expect.anything(), "your-account");
	});

	it.each([
		["Your-account secret with connected event", "your-account", "acct_connected"],
		["connected secret with platform event", "connected-accounts", undefined],
	] as const)("rejects %s before intake", async (_label, role, account) => {
		const mismatchedEvent = event(account ? { account } : {});
		mocks.verify.mockResolvedValue({ event: mismatchedEvent, role });
		const { POST } = await import("../+server");

		await expect(POST({ request: request() } as Parameters<typeof POST>[0])).rejects.toMatchObject({
			status: 400,
			body: { message: "Webhook account scope does not match its destination" },
		});
		expect(mocks.process).not.toHaveBeenCalled();
		expect(mocks.getLumaPrintsClient).not.toHaveBeenCalled();
		expect(mocks.logStructured).toHaveBeenCalledWith({
			event: "webhook.commerce_scope_rejected",
			level: "error",
			stage: "webhook",
			meta: {
				eventType: "checkout.session.completed",
				role,
				hasConnectedAccount: Boolean(account),
			},
		});
	});

	it("retains each declared single-role deployment and fails closed without either secret", async () => {
		const { POST } = await import("../+server");
		mocks.env.STRIPE_CONNECT_WEBHOOK_SECRET = undefined;
		const platformRequest = request();
		await POST({ request: platformRequest } as Parameters<typeof POST>[0]);
		expect(mocks.verify).toHaveBeenLastCalledWith(
			platformRequest,
			mocks.stripe,
			[{ role: "your-account", secret: "platform-secret" }],
			"Commerce webhook",
		);

		mocks.env.STRIPE_CONNECT_WEBHOOK_SECRET = "connect-secret";
		mocks.env.STRIPE_WEBHOOK_SECRET = undefined;
		mocks.verify.mockResolvedValue({
			event: event({ account: "acct_connected" }),
			role: "connected-accounts",
		});
		const connectRequest = request();
		await POST({ request: connectRequest } as Parameters<typeof POST>[0]);
		expect(mocks.verify).toHaveBeenLastCalledWith(
			connectRequest,
			mocks.stripe,
			[{ role: "connected-accounts", secret: "connect-secret" }],
			"Commerce webhook",
		);

		mocks.env.STRIPE_CONNECT_WEBHOOK_SECRET = undefined;
		const missingRequest = request();
		await expect(POST({ request: missingRequest } as Parameters<typeof POST>[0])).rejects.toThrow(
			"Stripe commerce webhook secret is not set",
		);
		expect(mocks.process).toHaveBeenCalledTimes(2);
	});

	it("records signed deauthorization while order producers are closed without order/email/supplier adapters", async () => {
		mocks.env.ORDER_PRODUCERS_STATE = "closed";
		const account = "acct_client12345678901";
		mocks.convex.query.mockResolvedValue({
			_id: "client-id",
			siteUrl: "studio.example",
			tenantId: "tenant-id",
			stripeConnectedAccountId: account,
			stripeConnectAttempt: { platformAccountId: "acct_platform1234567890", livemode: false },
		});
		mocks.verify.mockResolvedValue({
			role: "connected-accounts",
			event: event({
				type: "account.application.deauthorized",
				account,
				livemode: false,
				data: { object: { id: "ca_application", object: "application" } },
			}),
		});
		const { POST } = await import("../+server");
		const response = await POST({ request: request() } as Parameters<typeof POST>[0]);
		expect(response.status).toBe(200);
		expect(mocks.convex.mutation).toHaveBeenCalledWith(expect.anything(), {
			clientId: "client-id",
			accountId: account,
			platformAccountId: "acct_platform1234567890",
			livemode: false,
			eventId: "evt_test_123",
			webhookSecret: "webhook-secret",
		});
		expect(mocks.process).not.toHaveBeenCalled();
		expect(mocks.getResend).not.toHaveBeenCalled();
		expect(mocks.getLumaPrintsClient).not.toHaveBeenCalled();
	});

	it.each(["signature", "destination"])(
		"rejects lifecycle %s failures before status writes",
		async (failure) => {
			if (failure === "signature") mocks.verify.mockRejectedValue(new Error("invalid signature"));
			else
				mocks.verify.mockResolvedValue({
					role: "your-account",
					event: event({
						type: "account.application.deauthorized",
						account: "acct_client12345678901",
					}),
				});
			const { POST } = await import("../+server");
			await expect(
				POST({ request: request() } as Parameters<typeof POST>[0]),
			).rejects.toBeDefined();
			expect(mocks.convex.query).not.toHaveBeenCalled();
			expect(mocks.convex.mutation).not.toHaveBeenCalled();
			expect(mocks.process).not.toHaveBeenCalled();
		},
	);

	it("measures verification and awaited intake before acknowledgement without retaining event data", async () => {
		vi.useFakeTimers({ toFake: ["performance"] });
		const { POST } = await import("../+server");
		const verified = Promise.withResolvers<{ event: Stripe.Event; role: "your-account" }>();
		const processed = Promise.withResolvers<void>();
		const intakeStarted = Promise.withResolvers<void>();
		mocks.verify.mockReturnValueOnce(verified.promise);
		mocks.process.mockImplementationOnce(() => {
			intakeStarted.resolve();
			return processed.promise;
		});
		const pending = POST({ request: request() } as Parameters<typeof POST>[0]);
		vi.advanceTimersByTime(250);
		verified.resolve({ event: event(), role: "your-account" });
		await intakeStarted.promise;
		expect(mocks.logStructured).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1250);
		processed.resolve();
		expect((await pending).status).toBe(200);
		expect(mocks.logStructured).toHaveBeenLastCalledWith({
			event: "webhook.commerce_response",
			stage: "webhook",
			durationMs: 1500,
			meta: {
				metricVersion: 1,
				phase: "intake",
				category: "commerce_checkout",
				destination: "your-account",
				mode: "unknown",
				status: 200,
			},
		});
	});

	it("records rejection and replay timing while retaining the original response", async () => {
		const { POST } = await import("../+server");
		mocks.env.ORDER_PRODUCERS_STATE = "closed";
		await expect(POST({ request: request() } as Parameters<typeof POST>[0])).rejects.toMatchObject({
			status: 503,
		});
		expect(mocks.logStructured).toHaveBeenLastCalledWith(
			expect.objectContaining({
				event: "webhook.commerce_response",
				meta: expect.objectContaining({ phase: "admission", status: 503 }),
			}),
		);
		mocks.convex.query.mockResolvedValueOnce({ source: "order", siteUrl: "angelsrest.online" });
		expect((await POST({ request: request() } as Parameters<typeof POST>[0])).status).toBe(200);
		expect(mocks.logStructured).toHaveBeenLastCalledWith(
			expect.objectContaining({
				meta: expect.objectContaining({ phase: "admission", status: 200 }),
			}),
		);
	});

	it("does not change acknowledgement when the timing sink fails", async () => {
		const { POST } = await import("../+server");
		mocks.logStructured.mockImplementationOnce(() => {
			throw new Error("telemetry unavailable");
		});
		expect((await POST({ request: request() } as Parameters<typeof POST>[0])).status).toBe(200);
	});

	it.each(["account.updated", "capability.updated", "account.application.deauthorized"] as const)(
		"classifies %s with the real account lifecycle handler",
		async (type) => {
			const account = "acct_client12345678901";
			mocks.verify.mockResolvedValue({
				role: "connected-accounts",
				event: event({
					type,
					account,
					livemode: false,
					data: {
						object: {
							id: type === "account.updated" ? account : "capability_or_application",
							account,
						},
					},
				}),
			});
			const { POST } = await import("../+server");
			expect((await POST({ request: request() } as Parameters<typeof POST>[0])).status).toBe(200);
			expect(mocks.process).not.toHaveBeenCalled();
			expect(mocks.getResend).not.toHaveBeenCalled();
			expect(mocks.logStructured).toHaveBeenLastCalledWith(
				expect.objectContaining({
					meta: expect.objectContaining({
						phase: "lifecycle",
						category: "account_lifecycle",
						status: 200,
					}),
				}),
			);
		},
	);
});

describe("durable commerce acknowledgement", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.env.ORDER_PRODUCERS_STATE = "closed";
		mocks.env.COMMERCE_INTAKE_ENABLED = "false";
		mocks.env.WEBHOOK_SECRET = "webhook-secret";
		mocks.verify.mockResolvedValue({ event: event(), role: "your-account" });
		mocks.convex.mutation.mockReset().mockResolvedValue({ kind: "accepted", state: "pending" });
	});

	it("honors an accepted receipt before closure and disabled new-acceptance checks", async () => {
		const { POST } = await import("../+server");
		const response = await POST({ request: request() } as Parameters<typeof POST>[0]);
		expect(response.status).toBe(200);
		expect(mocks.convex.mutation).toHaveBeenCalledWith(expect.anything(), {
			stripeEventId: "evt_test_123",
			eventJson: null,
			allowNew: false,
			webhookSecret: "webhook-secret",
		});
		expect(mocks.convex.query).not.toHaveBeenCalled();
		expect(mocks.process).not.toHaveBeenCalled();
		expect(mocks.getResend).not.toHaveBeenCalled();
	});

	it("waits for the persistence transaction before returning success", async () => {
		let resolveReceipt: (value: { kind: "accepted" }) => void = () => {
			throw new Error("Not started");
		};
		mocks.convex.mutation.mockImplementation(
			() =>
				new Promise((resolve) => {
					resolveReceipt = resolve;
				}),
		);
		const { POST } = await import("../+server");
		let acknowledged = false;
		const response = POST({ request: request() } as Parameters<typeof POST>[0]).then((value) => {
			acknowledged = true;
			return value;
		});
		await vi.waitFor(() => expect(mocks.convex.mutation).toHaveBeenCalledOnce());
		expect(acknowledged).toBe(false);
		resolveReceipt({ kind: "accepted" });
		expect((await response).status).toBe(200);
	});

	it("keeps persistence failure retryable by Stripe without inline provider effects", async () => {
		mocks.convex.mutation.mockRejectedValue(new Error("Synthetic lost acknowledgement"));
		const { POST } = await import("../+server");
		await expect(POST({ request: request() } as Parameters<typeof POST>[0])).rejects.toMatchObject({
			status: 503,
		});
		expect(mocks.process).not.toHaveBeenCalled();
		expect(mocks.getResend).not.toHaveBeenCalled();
	});

	it("never consults intake for a wrong destination or unverified request", async () => {
		const { POST } = await import("../+server");
		mocks.verify.mockResolvedValue({
			event: event({ account: "acct_wrong123456789012" }),
			role: "your-account",
		});
		await expect(POST({ request: request() } as Parameters<typeof POST>[0])).rejects.toMatchObject({
			status: 400,
		});
		mocks.verify.mockRejectedValue(new Error("Signature failed"));
		await expect(POST({ request: request() } as Parameters<typeof POST>[0])).rejects.toThrow(
			"Signature failed",
		);
		expect(mocks.convex.mutation).not.toHaveBeenCalled();
	});
});
