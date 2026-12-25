/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { gmailPolicy, gmailScopes } from "./helpers/gmail/policy";
import { sealToken } from "./helpers/gmail/protocol";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const siteUrl = "gmail-polling.example.test",
	mailbox = "owner@example.test",
	recipient = "guest@example.test",
	secret = "synthetic-only-gmail-server-credential",
	key = Buffer.alloc(32, 9).toString("base64url");
const minute = 60_000,
	day = 24 * 60 * minute,
	start = Date.UTC(2026, 0, 1);

/** A synthetic Google whose history grows as `mail` arrives. `syncs` holds the minute of every history read. */
const google = { down: false, mail: [] as { id: string; at: number }[], requests: 0, syncs: [] as number[], sends: 0, watches: 0 };
beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(start);
	Object.assign(google, { down: false, mail: [], requests: 0, syncs: [], sends: 0, watches: 0 });
	for (const [name, value] of Object.entries({
		GMAIL_PILOT_ALLOWED_MAILBOXES: JSON.stringify([mailbox]),
		GMAIL_PILOT_ALLOWED_RECIPIENTS: JSON.stringify([recipient]),
		GMAIL_CONNECTOR_SECRET: secret,
		GMAIL_TOKEN_ENCRYPTION_KEY: key,
		GMAIL_OAUTH_CLIENT_ID: "synthetic-only-client",
		GMAIL_OAUTH_CLIENT_SECRET: "synthetic-only-secret",
		GMAIL_PUBSUB_TOPIC: "projects/synthetic-only/topics/gmail",
	}))
		vi.stubEnv(name, value);
	vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
		const url = new URL(input);
		google.requests++;
		if (url.origin === "https://oauth2.googleapis.com") {
			if (google.down) return Response.json({}, { status: 503 });
			return Response.json({ access_token: "synthetic-only-access", scope: gmailScopes.join(" ") });
		}
		if (url.pathname.endsWith("/watch")) {
			google.watches++;
			return Response.json({ historyId: "1", expiration: String(Date.now() + 7 * day) });
		}
		if (url.pathname.endsWith("/profile")) return Response.json({ emailAddress: mailbox, historyId: "100" });
		if (url.pathname.endsWith("/messages/send")) {
			google.sends++;
			return Response.json({ id: `sent${google.sends}`, threadId: "thread1" });
		}
		if (url.pathname.endsWith("/history")) {
			google.syncs.push(minutes());
			const arrived = google.mail.filter((m) => m.at <= Date.now());
			const seen = Number(url.searchParams.get("startHistoryId")) - 100;
			return Response.json({
				historyId: String(100 + arrived.length),
				history: arrived.slice(seen).map(({ id }) => ({ messagesAdded: [{ message: { id, threadId: "thread1" } }] })),
			});
		}
		const id = url.pathname.split("/").at(-1) ?? "";
		if (url.pathname.endsWith("/threads/thread1")) return Response.json({ id: "thread1", messages: [] });
		if (google.mail.some((m) => m.id === id))
			return Response.json({
				id, threadId: "thread1", labelIds: ["INBOX"], internalDate: String(Date.now()),
				payload: {
					mimeType: "text/plain",
					headers: [
						{ name: "From", value: recipient }, { name: "To", value: mailbox },
						{ name: "Subject", value: "Synthetic conversation" }, { name: "Message-ID", value: `<${id}@example.test>` },
					],
					body: { data: Buffer.from("Incoming guest reply").toString("base64url") },
				},
			});
		throw new Error("Unexpected synthetic request");
	}));
});
afterEach(() => {
	vi.clearAllTimers();
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
});
const minutes = () => Math.floor((Date.now() - start) / minute);

async function setup(fields: Partial<Doc<"gmailMailboxes">> = {}) {
	const t = convexTest(schema, modules);
	const ids = await t.run(async (ctx) => {
		await ctx.db.insert("platformClients", {
			siteUrl, name: "Synthetic tenant", email: mailbox, adminEmails: [mailbox], tier: "full", subscriptionStatus: "active", role: "client",
		});
		const mailboxId = await ctx.db.insert("gmailMailboxes", {
			siteUrl, address: mailbox, status: "connected", generation: 1, encryptedRefreshToken: sealToken("synthetic-only-refresh", siteUrl, key),
			cursor: "100", watchExpiresAt: start + 7 * day, watchRenewedAt: start, lastSyncAt: start, ...fields,
		});
		const inquiryId = await ctx.db.insert("inquiries", {
			siteUrl, name: "Synthetic guest", email: recipient, subject: "Synthetic conversation", message: "Synthetic inquiry", status: "new",
		});
		const conversationId = await ctx.db.insert("gmailConversations", {
			siteUrl, mailboxId, inquiryId, recipient, subject: "Synthetic conversation", threadId: "thread1", lastRfcId: "<parent@example.test>", revision: 0,
		});
		return { mailboxId, conversationId };
	});
	const admin = t.withIdentity({ subject: "sync-owner", email: mailbox, emailVerified: true });
	const row = async () => (await t.run((ctx) => ctx.db.get(ids.mailboxId)))!;
	/** Runs the minute cron, with every job it schedules, at each of the given minutes. */
	async function poll(from: number, to = from) {
		for (let at = from; at <= to; at++) {
			vi.setSystemTime(start + at * minute);
			await t.mutation(internal.gmailState.maintain, {});
			await t.finishAllScheduledFunctions(vi.runAllTimers);
		}
	}
	const push = (historyId: string) =>
		t.action(api.gmailNode.push, { secret, address: mailbox, pubsubId: `notice${historyId}`, historyId });
	async function queueReply() {
		await admin.mutation(api.gmailConversations.saveDraft, { conversationId: ids.conversationId, text: "A deliberate reply", attachmentIds: [], expectedRevision: 0 });
		return admin.mutation(api.gmailConversations.queueSend, {
			conversationId: ids.conversationId, requestId: "10000000-0000-4000-8000-000000000001", draftRevision: 1, conversationRevision: 0,
		});
	}
	/** What an open admin tab would say about freshness right now. */
	async function shownStale() {
		const { mailbox: m, policy } = await admin.query(api.gmailConversations.connection, { siteUrl });
		return !m?.lastSyncAt || Date.now() - m.lastSyncAt > policy.staleAfterMs;
	}
	return { t, admin, ...ids, row, poll, push, queueReply, shownStale };
}

describe("how often the minute poll syncs a mailbox", () => {
	test("an idle mailbox is synced once per interval, not once per minute", async () => {
		const s = await setup();
		await s.poll(1, 60);
		expect(google.syncs).toEqual([5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60]);
		expect(google.requests).toBe(24);
	});
	test("a push still syncs at once and restarts the interval", async () => {
		const s = await setup();
		await s.poll(1, 2);
		google.mail.push({ id: "incoming1", at: start + 2 * minute + 1000 });
		vi.setSystemTime(start + 3 * minute);
		expect(await s.push("101")).toBe(true);
		expect(await s.t.run((ctx) => ctx.db.query("gmailMessages").collect())).toHaveLength(1);
		await s.poll(4, 8);
		expect(google.syncs).toEqual([3, 8]);
	});
	test.each<[string, Partial<Doc<"gmailMailboxes">>]>([
		["a stored page", { pending: { kind: "history", refs: [], offset: 0, done: true, endHistoryId: "100" } }],
		["another history page", { pageToken: "page2" }],
		["thread recovery", { resync: { anchor: "100" } }],
		["requested recovery", { forceRecovery: true }],
		["catch-up after recovery", { catchingUp: true }],
		["an error without a recorded failure", { syncError: "Gmail sync is interrupted" }],
		["a run that died holding the lease", { lease: "dead", leaseExpiresAt: start + minute }],
	])("%s is picked up on the next minute", async (_name, fields) => {
		const s = await setup({ lastSyncAt: start + minute - 1, ...fields });
		await s.poll(1);
		const m = await s.row();
		expect(m).toMatchObject({ lastSyncAt: start + minute });
		for (const field of ["pending", "pageToken", "resync", "forceRecovery", "catchingUp", "syncError", "lease"])
			expect(m).not.toHaveProperty(field);
	});
	test("a run in progress is left alone, however old the last sync is", async () => {
		const s = await setup({ lastSyncAt: start - day, lease: "busy", leaseExpiresAt: start + minute + 1 });
		vi.setSystemTime(start + minute);
		await s.t.mutation(internal.gmailState.maintain, {});
		expect(await s.t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect())).toEqual([]);
	});
	test("the watch is renewed on the minute it falls due, even when the mailbox was just synced", async () => {
		for (const fields of [{ watchRenewedAt: start - day + 3 * minute }, { watchExpiresAt: start + 63 * minute - 1 }]) {
			google.watches = 0;
			const s = await setup({ ...fields, lastSyncAt: start + 2 * minute });
			await s.poll(1, 2);
			expect(google.watches).toBe(0);
			await s.poll(3, 4);
			expect(google.watches).toBe(1);
			expect(await s.row()).toMatchObject({ watchRenewedAt: start + 3 * minute, watchExpiresAt: start + 3 * minute + 7 * day });
		}
	});
});

describe("when Google cannot be reached", () => {
	test("retries start the next minute, spread out to the interval, and stop the first time one works", async () => {
		const s = await setup();
		google.down = true;
		const attempts: number[] = [];
		for (let at = 1; at <= 60; at++) {
			const before = google.requests;
			await s.poll(at);
			if (google.requests > before) attempts.push(at);
		}
		expect(attempts).toEqual([5, 6, 7, 9, 13, 18, 23, 28, 33, 38, 43, 48, 53, 58]);
		expect(await s.row()).toMatchObject({ status: "connected", syncError: expect.stringContaining("interrupted"), syncFailure: { count: 14 } });
		google.down = false;
		await s.poll(61, 63);
		expect(await s.row()).toMatchObject({ lastSyncAt: start + 63 * minute });
		expect(await s.row()).not.toHaveProperty("syncError");
		// A later outage starts a new series instead of inheriting the long wait.
		google.down = true;
		await s.poll(68);
		expect(await s.row()).toMatchObject({ syncFailure: { at: start + 68 * minute, count: 1 } });
		google.down = false;
		await s.poll(69);
		expect(await s.row()).toMatchObject({ lastSyncAt: start + 69 * minute });
	});
	test("a push, a manual sync or a reconnect does not wait for the next retry", async () => {
		const waiting = { syncError: "Gmail sync is interrupted", syncFailure: { at: start + minute - 1, count: 9 } };
		const pushed = await setup(waiting);
		await pushed.poll(1);
		expect(google.requests).toBe(0);
		google.mail.push({ id: "incoming1", at: start });
		expect(await pushed.push("101")).toBe(true);
		const manual = await setup(waiting);
		await manual.admin.mutation(api.gmailConversations.requestSync, { siteUrl });
		await manual.t.finishAllScheduledFunctions(vi.runAllTimers);
		expect(await manual.row()).toMatchObject({ lastSyncAt: Date.now() });
		const reconnected = await setup({ ...waiting, status: "reconnect" });
		await reconnected.t.mutation(internal.gmailState.install, {
			siteUrl, address: mailbox, encryptedRefreshToken: sealToken("synthetic-only-refresh", siteUrl, key), historyId: "100", watchExpiresAt: start + 7 * day,
		});
		expect(await reconnected.row()).not.toHaveProperty("syncFailure");
	});
});

describe("when push notices stop", () => {
	test("new mail appears within the interval and one poll, and the mailbox is never called stale while that holds", async () => {
		for (const late of [1, 2 * minute, 5 * minute - 1]) {
			const s = await setup();
			// Synced at minute 0; the message arrives afterwards and no notice follows.
			google.mail = [{ id: "incoming1", at: start + late }];
			let seen = 0;
			for (let at = 1; at <= 10 && !seen; at++) {
				vi.setSystemTime(start + at * minute - 1);
				expect(await s.shownStale()).toBe(false);
				await s.poll(at);
				if ((await s.t.run((ctx) => ctx.db.query("gmailMessages").collect())).length) seen = Date.now();
			}
			expect(seen - (start + late)).toBeLessThanOrEqual(gmailPolicy.syncIntervalMs + minute);
		}
	});
	test("a mailbox that polls no longer reach is called stale and cannot queue a send", async () => {
		const s = await setup();
		vi.setSystemTime(start + gmailPolicy.staleAfterMs);
		expect(await s.shownStale()).toBe(false);
		vi.setSystemTime(start + gmailPolicy.staleAfterMs + 1);
		expect(await s.shownStale()).toBe(true);
		await expect(s.queueReply()).rejects.toThrow("Sync Gmail before sending");
		// The oldest a healthy mailbox can get: the interval, the wait for the next poll, and a full lease.
		expect(gmailPolicy.staleAfterMs).toBeGreaterThan(gmailPolicy.syncIntervalMs + minute + gmailPolicy.leaseMs);
	});
	test("a reply written without the guest's latest message is stopped before Gmail sees it", async () => {
		const s = await setup();
		google.mail = [{ id: "incoming1", at: start + 1000 }];
		vi.setSystemTime(start + 4 * minute);
		const attemptId = await s.queueReply();
		await s.t.finishAllScheduledFunctions(vi.runAllTimers);
		expect(await s.t.run((ctx) => ctx.db.get(attemptId))).toMatchObject({ status: "failed", problem: expect.stringContaining("changed before send") });
		expect(google.sends).toBe(0);
		expect(await s.t.run((ctx) => ctx.db.query("gmailMessages").collect())).toHaveLength(1);
	});
});

describe("sends do not depend on the poll being due", () => {
	const lost = async (s: Awaited<ReturnType<typeof setup>>, status: "queued" | "submitting", startedAt?: number) =>
		s.t.run((ctx) => ctx.db.insert("gmailSendAttempts", {
			siteUrl, mailboxId: s.mailboxId, conversationId: s.conversationId, author: "a", requestId: "10000000-0000-4000-8000-000000000002",
			rfcId: "<lost@gmail.angelsrest.invalid>", recipient, subject: "Synthetic conversation", text: "A deliberate reply", threadId: "thread1",
			parentRfcId: "<parent@example.test>", attachmentIds: [], draftRevision: 1, conversationRevision: 0, generation: 1, status, startedAt,
		}));
	test("a queued send whose job was lost goes out once, on the next minute", async () => {
		const s = await setup({ lastSyncAt: start + minute - 1 });
		const attemptId = await lost(s, "queued");
		await s.poll(1);
		expect(await s.t.run((ctx) => ctx.db.get(attemptId))).toMatchObject({ status: "accepted" });
		await s.poll(2, 10);
		expect(google.sends).toBe(1);
	});
	test("a stuck submission is marked uncertain after two minutes while failed syncs back off, and is never sent again", async () => {
		const s = await setup({ syncError: "Gmail sync is interrupted", syncFailure: { at: start, count: 9 } });
		const attemptId = await lost(s, "submitting", start);
		await s.poll(1, 2);
		expect(await s.t.run((ctx) => ctx.db.get(attemptId))).toMatchObject({ status: "submitting" });
		await s.poll(3);
		expect(await s.t.run((ctx) => ctx.db.get(attemptId))).toMatchObject({ status: "uncertain" });
		await s.poll(4, 10);
		expect(google.sends).toBe(0);
	});
});
