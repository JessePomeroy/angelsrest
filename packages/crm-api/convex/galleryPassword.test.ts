/// <reference types="vite/client" />

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const SITE = "locked-gallery.example";
const ADMIN = "admin@locked-gallery.example";
const OPENS = "opens";
const WRONG = "Invalid gallery link or password.";
const LOCKED = "Too many attempts. Please wait 15 minutes and try again.";

async function setup() {
	const t = convexTest(schema, modules);
	for (const [siteUrl, email] of [[SITE, ADMIN], ["other.example", "admin@other.example"]] as const) {
		await t.mutation(internal.platform.seedClient, {
			name: siteUrl,
			email,
			siteUrl,
			tier: "full",
			subscriptionStatus: "active",
			adminEmails: [email],
			role: "client",
		});
	}
	const signIn = (email: string) => t.withIdentity({ subject: email, email, emailVerified: true });
	const admin = signIn(ADMIN);
	const clientId = await admin.mutation(api.crm.createClient, {
		siteUrl: SITE,
		name: "Gallery Client",
		category: "photography",
		type: "wedding",
	});
	const galleryId = await admin.mutation(api.galleries.create, {
		siteUrl: SITE,
		clientId,
		name: "Locked Delivery",
		slug: "locked-delivery",
		downloadEnabled: true,
		favoritesEnabled: true,
	});
	await admin.mutation(api.galleries.update, { id: galleryId, siteUrl: SITE, status: "published" });
	const createLink = () =>
		admin.mutation(api.portal.createToken, { siteUrl: SITE, type: "gallery", documentId: galleryId, clientId });
	const setPassword = (password: string | null, caller: Pick<typeof t, "action"> = admin) =>
		caller.action(api.galleryPassword.setPassword, { galleryId, siteUrl: SITE, password });
	const enter = (token: string, password: string) =>
		t.action(api.galleryPassword.verifyPassword, { token, password }).then(
			() => OPENS,
			(error) => String(error.data ?? error.message),
		);
	const lockOut = async (token: string) => {
		for (let attempt = 0; attempt < 5; attempt++) expect(await enter(token, "wrong-password")).toBe(WRONG);
		expect(await enter(token, "wrong-password")).toBe(LOCKED);
	};
	await setPassword("first-password");
	return { t, signIn, galleryId, token: await createLink(), createLink, setPassword, enter, lockOut };
}

describe("gallery password lockout", () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ["Date"] });
	});
	afterEach(() => {
		vi.useRealTimers();
	});
	/** People take at least a moment between two steps. */
	const later = (ms = 1_000) => vi.setSystemTime(Date.now() + ms);

	test("a new password opens the gallery at once, on every locked link", async () => {
		const { token, createLink, setPassword, enter, lockOut } = await setup();
		const secondLink = await createLink();
		await lockOut(token);
		await lockOut(secondLink);
		later();
		await setPassword("second-password");

		expect(await enter(token, "first-password")).toBe(WRONG);
		expect(await enter(token, "second-password")).toBe(OPENS);
		expect(await enter(secondLink, "second-password")).toBe(OPENS);
	});

	test("removing the password and protecting the gallery again starts with no tries used", async () => {
		const { token, setPassword, enter, lockOut } = await setup();
		await lockOut(token);
		later();
		await setPassword(null);
		later();
		await setPassword("second-password");
		expect(await enter(token, "second-password")).toBe(OPENS);
	});

	test("a guesser gets five tries at the new password, then waits the full 15 minutes", async () => {
		const { token, setPassword, enter, lockOut } = await setup();
		await lockOut(token);
		later();
		await setPassword("second-password");
		later();
		await lockOut(token);

		later(15 * 60_000 - 1_000);
		expect(await enter(token, "second-password")).toBe(LOCKED);
		later(1_000);
		expect(await enter(token, "second-password")).toBe(OPENS);
	});

	test("nobody but the gallery's own photographer can end a lockout", async () => {
		const { t, signIn, token, setPassword, enter, lockOut } = await setup();
		await lockOut(token);
		later();
		await expect(setPassword("first-password", t)).rejects.toThrow();
		await expect(setPassword("first-password", signIn("admin@other.example"))).rejects.toThrow();
		await expect(setPassword(null, t)).rejects.toThrow();
		expect(await enter(token, "first-password")).toBe(LOCKED);
	});

	test("changing the password still ends access granted under the old one", async () => {
		const { t, galleryId, token, setPassword } = await setup();
		const { accessGrant } = await t.action(api.galleryPassword.verifyPassword, { token, password: "first-password" });
		const readPhotos = () => t.query(api.galleries.getImages, { galleryId, token, accessGrant });
		await expect(readPhotos()).resolves.toEqual([]);
		later();
		await setPassword("second-password");
		await expect(readPhotos()).rejects.toThrow("Gallery password required");
	});
});
