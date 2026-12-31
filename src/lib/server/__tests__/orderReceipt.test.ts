import { Resend } from "resend";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { sendOrderReceipt } from "../orderReceipt";

vi.mock("$env/dynamic/private", () => ({ env: { WEBHOOK_SECRET: "synthetic" } }));
vi.mock("$lib/server/logger", () => ({ logStructured: vi.fn() }));

const CUSTOMER = "order-receipt-customer:cs_1";
const ADMIN = "order-receipt-admin:cs_1";
const refusal = (statusCode: number, name: string) => async () =>
	Response.json({ statusCode, name, message: name }, { status: statusCode });
const dropped = async (): Promise<Response> => {
	throw new TypeError("fetch failed");
};
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Answer = (accept: () => Response) => Promise<Response>;

/** An email service that, like Resend, sends one email per key and repeats its first answer. */
function emailService(answer: (key: string, attempt: number) => Answer | undefined) {
	const requests: string[] = [];
	const sent = new Map<string, string>();
	vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
		const key = new Headers(init.headers).get("Idempotency-Key") ?? `no key ${requests.length}`;
		requests.push(key);
		const accept = () => {
			const id = sent.get(key) ?? `email-${sent.size + 1}`;
			sent.set(key, id);
			return Response.json({ id });
		};
		const special = answer(key, requests.filter((request) => request === key).length);
		return special ? special(accept) : accept();
	});
	return { requests, sent };
}

async function deliver() {
	const recorded: string[] = [];
	const convex = {
		mutation: async (_reference: unknown, args: { audience?: string }) => {
			if (!args.audience) {
				return { kind: "send", customer: true, admin: true, expiresAt: Date.now() + 60_000 };
			}
			recorded.push(args.audience);
			return true;
		},
	};
	const input = {
		session: {
			id: "cs_1",
			payment_status: "paid",
			amount_total: 1000,
			payment_intent: "pi_1",
			metadata: {},
			customer_details: null,
		},
		customerEmail: "guest@example.test",
		shippingDetails: null,
		lineItems: [],
		orderNumber: "ORD-1",
		fulfillmentType: "lumaprints",
	} satisfies Parameters<typeof sendOrderReceipt>[3];
	const startedAt = Date.now();
	const delivery = sendOrderReceipt(
		convex as never,
		new Resend("re_test"),
		"order" as never,
		input,
	).then((error) => ({ error, tookMs: Date.now() - startedAt }));
	await vi.advanceTimersByTimeAsync(20_000);
	return { ...(await delivery), recorded: recorded.sort() };
}

describe("order receipt delivery", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	test.each<[string, Answer]>([
		["a busy email service", refusal(429, "rate_limit_exceeded")],
		["an email service error", refusal(500, "application_error")],
		["a gateway error page", async () => new Response("<h1>Bad gateway</h1>", { status: 502 })],
		["a dropped connection", dropped],
		[
			"an accepted email whose answer was lost",
			async (accept) => {
				accept();
				return dropped();
			},
		],
	])("sends both emails once despite %s on the first try", async (_name, failure) => {
		const service = emailService((_key, attempt) => (attempt === 1 ? failure : undefined));
		const { error, recorded, tookMs } = await deliver();

		expect(error).toBeUndefined();
		expect(recorded).toEqual(["admin", "customer"]);
		expect([...service.sent.keys()].sort()).toEqual([ADMIN, CUSTOMER]);
		expect(service.requests.sort()).toEqual([ADMIN, ADMIN, CUSTOMER, CUSTOMER]);
		expect(tookMs).toBeLessThan(2_000);
	});

	test("repeats only the email that failed", async () => {
		const service = emailService((key, attempt) =>
			key === CUSTOMER && attempt === 1 ? refusal(429, "rate_limit_exceeded") : undefined,
		);
		expect((await deliver()).error).toBeUndefined();
		expect(service.requests.sort()).toEqual([ADMIN, CUSTOMER, CUSTOMER]);
	});

	test.each([
		[403, "validation_error"],
		[422, "missing_required_field"],
		[409, "invalid_idempotent_request"],
		[429, "daily_quota_exceeded"],
		[429, "monthly_quota_exceeded"],
	])("does not repeat a lasting refusal (%i %s)", async (status, name) => {
		const service = emailService(() => refusal(status, name));
		const { error, recorded, tookMs } = await deliver();
		expect(error).toBeInstanceOf(Error);
		expect(recorded).toEqual([]);
		expect(service.requests).toHaveLength(2);
		expect(tookMs).toBe(0);
	});

	test("gives up after one repeat while the email service is down", async () => {
		const service = emailService(() => refusal(503, "service_unavailable"));
		const { error, tookMs } = await deliver();
		expect(error).toBeInstanceOf(Error);
		expect(service.requests).toHaveLength(4);
		expect(tookMs).toBeLessThan(2_000);
	});

	test.each<[string, number, (attempt: number) => Answer]>([
		[
			"the first try fails too late for a repeat",
			2,
			() => async () => {
				await wait(4_500);
				return dropped();
			},
		],
		[
			"the repeat never answers",
			4,
			(attempt) => (attempt === 1 ? dropped : () => new Promise(() => {})),
		],
	])("answers within the same 5 seconds when %s", async (_name, requests, answer) => {
		const service = emailService((_key, attempt) => answer(attempt));
		const { error, tookMs } = await deliver();
		expect(error).toBeInstanceOf(Error);
		expect(service.requests).toHaveLength(requests);
		expect(tookMs).toBeLessThanOrEqual(5_000);
	});
});
