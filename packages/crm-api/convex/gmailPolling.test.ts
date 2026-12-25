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
/** Google announced this watch when it was set, and the mailbox has been quiet since. */
const proven = { watchRenewedAt: start - 60 * minute, lastNoticeAt: start - 60 * minute + 2000 };
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

async function setup(fields: Partial<Doc<"gmailMailboxes">> = {}) {
	const t = convexTest(schema, modules);
	const ids = await t.run(async (ctx) => {
		await ctx.db.insert("platformClients", {
			siteUrl, name: "Synthetic tenant", email: mailbox, adminEmails: [mailbox], tier: "full", subscriptionStatus: "active", role: "client",
		});
		const mailboxId = await ctx.db.insert("gmailMailboxes", {
			siteUrl, address: mailbox, status: "connected", generation: 1, encryptedRefreshToken: sealToken("synthetic-only-refresh", siteUrl, key),
			cursor: "100", watchExpiresAt: start + 6 * day, ...proven, lastSyncAt: start, ...fields,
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
	const imported = async () => (await t.run((ctx) => ctx.db.query("gmailMessages").collect())).length;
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
	return { t, admin, ...ids, row, poll, imported, push, queueReply, shownStale };
}

describe("a mailbox whose push notices are proven to arrive", () => {
	test("is checked every five minutes while quiet", async () => {
		const s = await setup();
		await s.poll(1, 60);
		expect(google.syncs).toEqual([5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60]);
		expect(google.requests).toBe(24);
	});
	test("keeps that rhythm when each run ends half a minute after its poll", async () => {
		const s = await setup({ lastSyncAt: start + 30_000 });
		await s.poll(1, 5);
		expect(google.syncs).toEqual([5]);
	});
	test("syncs at once on a notice, then every minute until five minutes have been quiet", async () => {
		const s = await setup();
		await s.poll(1, 2);
		google.mail.push({ id: "incoming1", at: start + 2 * minute + 1000 });
		vi.setSystemTime(start + 3 * minute);
		expect(await s.push("101")).toBe(true);
		expect(await s.imported()).toBe(1);
		await s.poll(4, 20);
		expect(google.syncs).toEqual([3, 4, 5, 6, 7, 12, 17]);
	});
	test("is checked every minute for five minutes after a send, which leaves other mailboxes alone", async () => {
		const s = await setup({ lastSyncAt: start + minute });
		vi.setSystemTime(start + minute);
		const attemptId = await s.queueReply();
		await s.t.finishAllScheduledFunctions(vi.runAllTimers);
		expect(await s.t.run((ctx) => ctx.db.get(attemptId))).toMatchObject({ status: "accepted" });
		google.syncs = [];
		await s.poll(2, 12);
		expect(google.syncs).toEqual([2, 3, 4, 5, 6, 11]);

		google.syncs = [];
		const other = await setup();
		await other.t.run(async (ctx) => {
			const { _id, _creationTime, ...m } = (await ctx.db.get(other.mailboxId))!;
			const mailboxId = await ctx.db.insert("gmailMailboxes", { ...m, siteUrl: "other.example.test", address: "other@example.test", status: "disconnected" });
			await ctx.db.insert("gmailSendAttempts", attempt({ ...other, mailboxId }, "accepted"));
		});
		await other.poll(1, 4);
		expect(google.syncs).toEqual([]);
	});
});

describe("every mailbox that could have missed a push is checked each minute", () => {
	test.each<[string, Partial<Doc<"gmailMailboxes">>]>([
		["no notice has ever arrived", { lastNoticeAt: undefined }],
		["no notice has arrived since the watch was renewed", { lastNoticeAt: proven.watchRenewedAt - 1 }],
		["a notice has just arrived", { lastNoticeAt: start }],
		["the daily renewal is five minutes away", { watchRenewedAt: start - day + 6 * minute, lastNoticeAt: start - day + 7 * minute }],
		["the watch is about to expire", { watchExpiresAt: start + 66 * minute - 1 }],
		["the watch has expired", { watchExpiresAt: start - minute }],
		["the last run failed", { syncError: "Gmail sync is interrupted" }],
		["it has never been synced", { lastSyncAt: undefined }],
		["a page is stored", { pending: { kind: "history", refs: [], offset: 0, done: true, endHistoryId: "100" } }],
		["another history page waits", { pageToken: "page2" }],
		["threads are being recovered", { resync: { anchor: "100" } }],
		["recovery was requested", { forceRecovery: true }],
		["it is catching up after recovery", { catchingUp: true }],
		["a run died holding the lease", { lease: "dead", leaseExpiresAt: start + minute }],
	])("%s", async (_name, fields) => {
		const s = await setup({ lastSyncAt: start + minute - 1, ...fields });
		await s.poll(1);
		expect(google.requests).toBeGreaterThan(0);
		const m = await s.row();
		expect(m).toMatchObject({ lastSyncAt: start + minute });
		for (const field of ["pending", "pageToken", "resync", "forceRecovery", "catchingUp", "syncError", "lease"])
			expect(m).not.toHaveProperty(field);
	});
	test("it stays that way for as long as notices do not arrive, and the tab keeps the two-minute limit", async () => {
		const s = await setup({ lastNoticeAt: undefined });
		await s.poll(1, 30);
		expect(google.syncs).toEqual(range(1, 30));
		vi.setSystemTime(start + 32 * minute);
		expect(await s.shownStale()).toBe(false);
		vi.setSystemTime(start + 32 * minute + 1);
		expect(await s.shownStale()).toBe(true);
		await expect(s.queueReply()).rejects.toThrow("Sync Gmail before sending");
	});
	test("the watch is renewed on the minute it falls due, and the new one has to prove itself", async () => {
		for (const fields of [
			{ watchRenewedAt: start - day + 8 * minute, lastNoticeAt: start - day + 9 * minute },
			{ watchExpiresAt: start + 68 * minute - 1 },
		]) {
			Object.assign(google, { watches: 0, syncs: [] });
			const s = await setup(fields);
			await s.poll(1, 7);
			expect(google.watches).toBe(0);
			await s.poll(8, 14);
			expect(google.watches).toBe(1);
			expect(await s.row()).toMatchObject({ watchRenewedAt: start + 8 * minute, watchExpiresAt: start + 8 * minute + 7 * day });
			expect(google.syncs).toEqual(range(3, 14));
			expect(await s.push("100")).toBe(true);
			await s.poll(15, 24);
			expect(google.syncs).toEqual([...range(3, 18), 23]);
		}
	});
});

describe("when Google cannot be reached", () => {
	test("it is tried every minute until a run succeeds", async () => {
		const s = await setup();
		google.down = true;
		await s.poll(1, 4);
		expect(google.requests).toBe(0);
		for (const at of range(5, 30)) {
			const before = google.requests;
			await s.poll(at);
			expect(google.requests).toBe(before + 1);
		}
		expect(await s.row()).toMatchObject({ status: "connected", syncError: expect.stringContaining("interrupted") });
		google.down = false;
		await s.poll(31, 41);
		expect(google.syncs).toEqual([31, 36, 41]);
		expect(await s.row()).not.toHaveProperty("syncError");
	});
	test("a notice that failed keeps one-minute checks going after recovery until a notice is covered", async () => {
		const s = await setup();
		google.down = true;
		google.mail.push({ id: "incoming1", at: start + 1000 });
		vi.setSystemTime(start + minute);
		expect(await s.push("101")).toBe(false);
		google.down = false;
		await s.poll(2, 12);
		expect(google.syncs).toEqual(range(2, 12));
		expect(await s.imported()).toBe(1);
		expect(await s.push("101")).toBe(true);
		await s.poll(13, 21);
		expect(google.syncs).toEqual([...range(2, 16), 21]);
	});
	test("a notice that met another run is picked up on the next minute, even if Pub/Sub gives up on it", async () => {
		const s = await setup({ lease: "busy", leaseExpiresAt: start + 30_000 });
		google.mail.push({ id: "incoming1", at: start });
		expect(await s.push("101")).toBe(false);
		// The other run read history before the message arrived, and ends normally.
		await s.t.mutation(internal.gmailState.release, { mailboxId: s.mailboxId, lease: "busy" });
		await s.poll(1);
		expect(await s.imported()).toBe(1);
		await s.poll(2, 8);
		expect(google.syncs).toEqual(range(1, 8));
	});
});

describe("when a push notice is lost", () => {
	test("the mail appears within five minutes and the tab never calls the mailbox stale", async () => {
		for (const late of [1, 2 * minute, 5 * minute - 1]) {
			const s = await setup();
			// Synced at minute 0; the message arrives afterwards and no notice follows.
			google.mail = [{ id: "incoming1", at: start + late }];
			let seen = 0;
			for (let at = 1; at <= 10 && !seen; at++) {
				vi.setSystemTime(start + at * minute - 1);
				expect(await s.shownStale()).toBe(false);
				await s.poll(at);
				if (await s.imported()) seen = at;
			}
			expect(seen).toBe(5);
		}
	});
	test("that one discovery brings back one-minute checks until a notice arrives", async () => {
		const s = await setup();
		google.mail = [{ id: "incoming1", at: start + 1000 }, { id: "incoming2", at: start + 20 * minute + 1000 }];
		await s.poll(1, 20);
		expect(await s.imported()).toBe(1);
		await s.poll(21);
		expect(await s.imported()).toBe(2);
		expect(google.syncs).toEqual([5, ...range(6, 21)]);
		expect(await s.push("102")).toBe(true);
		await s.poll(22, 30);
		expect(google.syncs).toEqual([5, ...range(6, 25), 30]);
	});
	test("a mailbox that polls no longer reach is called stale and cannot queue a send", async () => {
		const s = await setup();
		vi.setSystemTime(start + gmailPolicy.quietStaleAfterMs);
		expect(await s.shownStale()).toBe(false);
		vi.setSystemTime(start + gmailPolicy.quietStaleAfterMs + 1);
		expect(await s.shownStale()).toBe(true);
		await expect(s.queueReply()).rejects.toThrow("Sync Gmail before sending");
	});
	test("a reply written without the guest's latest message is stopped before Gmail sees it", async () => {
		const s = await setup();
		google.mail = [{ id: "incoming1", at: start + 1000 }];
		vi.setSystemTime(start + 4 * minute);
		const attemptId = await s.queueReply();
		await s.t.finishAllScheduledFunctions(vi.runAllTimers);
		expect(await s.t.run((ctx) => ctx.db.get(attemptId))).toMatchObject({ status: "failed", problem: expect.stringContaining("changed before send") });
		expect(google.sends).toBe(0);
		expect(await s.imported()).toBe(1);
	});
});

const attempt = (s: Pick<Awaited<ReturnType<typeof setup>>, "mailboxId" | "conversationId">, status: "queued" | "submitting" | "accepted", startedAt?: number) => ({
	siteUrl, mailboxId: s.mailboxId, conversationId: s.conversationId, author: "a", requestId: "10000000-0000-4000-8000-000000000002",
	rfcId: "<lost@gmail.angelsrest.invalid>", recipient, subject: "Synthetic conversation", text: "A deliberate reply", threadId: "thread1",
	parentRfcId: "<parent@example.test>", attachmentIds: [], draftRevision: 1, conversationRevision: 0, generation: 1, status, startedAt,
});
describe("sends do not depend on the mailbox being due", () => {
	test("a stuck submission is marked uncertain after two minutes and is never sent again", async () => {
		const s = await setup();
		const attemptId = await s.t.run((ctx) => ctx.db.insert("gmailSendAttempts", attempt(s, "submitting", start)));
		await s.poll(1, 2);
		expect(await s.t.run((ctx) => ctx.db.get(attemptId))).toMatchObject({ status: "submitting" });
		await s.poll(3);
		expect(await s.t.run((ctx) => ctx.db.get(attemptId))).toMatchObject({ status: "uncertain" });
		await s.poll(4, 10);
		expect(google.sends).toBe(0);
	});
	test("a queued send whose job was lost is settled on the next minute and submitted at most once", async () => {
		const s = await setup();
		const attemptId = await s.t.run((ctx) => ctx.db.insert("gmailSendAttempts", attempt(s, "queued")));
		await s.poll(1);
		const settled = await s.t.run((ctx) => ctx.db.get(attemptId));
		expect(["accepted", "failed"]).toContain(settled?.status);
		await s.poll(2, 10);
		expect(google.sends).toBe(settled?.status === "accepted" ? 1 : 0);
	});
});
