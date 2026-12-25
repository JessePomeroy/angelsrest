/// <reference types="vite/client" />
// @vitest-environment edge-runtime
import { convexTest } from "convex-test";
import type { PaginationResult } from "convex/server";
import type { Doc } from "./_generated/dataModel";
import { expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
const modules = import.meta.glob("./**/*.ts");
const siteUrl = "delivery-reliability.example";

async function setup() {
	const t = convexTest(schema, modules);
	await t.mutation(internal.platform.seedClient, { name: "Fictional studio", email: "admin@delivery-reliability.example", siteUrl,
		tier: "full", subscriptionStatus: "active", adminEmails: ["admin@delivery-reliability.example"], role: "client" });
	const admin = t.withIdentity({ subject: "admin", email: "admin@delivery-reliability.example", emailVerified: true });
	const clientId = await admin.mutation(api.crm.createClient, { siteUrl, name: "Fictional client", category: "photography", type: "wedding" });
	const galleryId = await admin.mutation(api.galleries.create, { siteUrl, clientId, name: "Fictional gallery", slug: "fictional", downloadEnabled: true, favoritesEnabled: false });
	return { t, admin, clientId, galleryId };
}

test("delivery pages reach older rows and filter before pagination", async () => {
	const { t, admin, clientId, galleryId } = await setup();
	await admin.mutation(api.galleries.update, { id: galleryId, siteUrl, status: "published" });
	await t.run(async (ctx) => {
		for (let index = 0; index < 101; index++) await ctx.db.insert("galleries", { siteUrl, clientId,
			name: `Archive ${index}`, slug: `archive-${index}`, status: "archived", imageCount: 0, totalSizeBytes: 0, downloadEnabled: false, favoritesEnabled: false });
		await ctx.db.insert("galleries", { siteUrl: "other.example", clientId, name: "Other", slug: "other", status: "published", imageCount: 0, totalSizeBytes: 0, downloadEnabled: false, favoritesEnabled: false });
	});
	const ids = [];
	let cursor: string | null = null;
	for (;;) {
		const page: PaginationResult<Doc<"galleries"> & { clientName: string; passwordProtected: boolean }> = await admin.query(api.galleries.listBySitePaginated, { siteUrl, paginationOpts: { numItems: 25, cursor } });
		expect(page.page.length).toBeLessThanOrEqual(25);
		expect(page.page.every((gallery) => gallery.siteUrl === siteUrl && gallery.clientName === "Fictional client" && gallery.passwordProtected === false)).toBe(true);
		ids.push(...page.page.map((gallery) => gallery._id));
		if (page.isDone) break;
		expect(page.continueCursor).not.toBe(cursor);
		cursor = page.continueCursor;
	}
	expect(new Set(ids).size).toBe(102);
	expect(ids).toContain(galleryId);
	const published = await admin.query(api.galleries.listBySitePaginated, { siteUrl, status: "published", paginationOpts: { numItems: 25, cursor: null } });
	expect(published.page.map((gallery) => gallery._id)).toEqual([galleryId]);
	await expect(t.query(api.galleries.listBySitePaginated, { siteUrl, paginationOpts: { numItems: 25, cursor: null } })).rejects.toThrow();
	await expect(admin.query(api.galleries.listBySitePaginated, { siteUrl: "other.example", paginationOpts: { numItems: 25, cursor: null } })).rejects.toThrow();
});

test("registration and scoped removal can replay without changing gallery totals twice", async () => {
	const { admin, galleryId } = await setup();
	const input = { siteUrl, galleryId, r2Key: `${siteUrl}/${galleryId}/original/photo.jpg`, filename: "photo.jpg", sizeBytes: 100, width: 120, height: 80 };
	const first = await admin.mutation(api.galleries.addImage, input);
	expect(await admin.mutation(api.galleries.addImage, input)).toBe(first);
	expect(await admin.query(api.galleries.get, { id: galleryId })).toMatchObject({ imageCount: 1, totalSizeBytes: 100 });
	await expect(admin.mutation(api.galleries.addImage, { ...input, sizeBytes: 101 })).rejects.toThrow("conflicts");
	await expect(admin.mutation(api.galleries.removeImage, { id: first, siteUrl: "other.example" })).rejects.toThrow();
	expect(await admin.query(api.galleries.get, { id: galleryId })).toMatchObject({ imageCount: 1, totalSizeBytes: 100 });
	await admin.mutation(api.galleries.removeImage, { id: first, siteUrl });
	expect(await admin.mutation(api.galleries.removeImage, { id: first, siteUrl })).toBeNull();
	expect(await admin.query(api.galleries.get, { id: galleryId })).toMatchObject({ imageCount: 0, totalSizeBytes: 0 });
	await expect(admin.mutation(api.galleries.removeImage, { id: first, siteUrl: "other.example" })).rejects.toThrow();
});

test("reordering writes only images whose order changes and verifies every id first", async () => {
	const { t, admin, clientId, galleryId } = await setup();
	const image = { width: 120, height: 80, sizeBytes: 100, isFavorite: false, downloadCount: 0 };
	const { ids, foreignId } = await t.run(async (ctx) => {
		const ids = [];
		for (let order = 0; order < 50; order++) ids.push(await ctx.db.insert("galleryImages", { ...image, siteUrl, galleryId, r2Key: `${order}.jpg`, filename: `${order}.jpg`, order }));
		const foreignGalleryId = await ctx.db.insert("galleries", { siteUrl: "other.example", clientId, name: "Other", slug: "other", status: "draft", imageCount: 1, totalSizeBytes: 100, downloadEnabled: false, favoritesEnabled: false });
		const foreignId = await ctx.db.insert("galleryImages", { ...image, siteUrl: "other.example", galleryId: foreignGalleryId, r2Key: "foreign.jpg", filename: "foreign.jpg", order: 0 });
		return { ids, foreignId };
	});
	const reorder = (updates: { id: typeof foreignId; order: number }[]) => admin.run(async (ctx) => {
		await ctx.runMutation(api.galleries.reorderImages, { updates });
		return (await ctx.meta.getTransactionMetrics()).documentsWritten.used;
	});
	const storedIds = async () => (await admin.query(api.galleries.getImages, { galleryId })).map((row) => row._id);

	// The admin grid sends every image on each drag. Moving one image 10 places changes 11 orders.
	const moved = [...ids.slice(0, 20), ...ids.slice(21, 31), ids[20], ...ids.slice(31)];
	const updates = moved.map((id, order) => ({ id, order }));
	expect(await reorder(updates)).toBe(11);
	expect(await storedIds()).toEqual(moved);
	expect(await reorder(updates)).toBe(0);
	expect(await reorder([])).toBe(0);

	// An unchanged order must not let another site's image or a missing image through.
	const reversed = [...moved].reverse().map((id, order) => ({ id, order }));
	await expect(reorder([...reversed, { id: foreignId, order: 0 }])).rejects.toThrow("Not found");
	await t.run(async (ctx) => { await ctx.db.delete(foreignId); });
	await expect(reorder([...reversed, { id: foreignId, order: 0 }])).rejects.toThrow("Not found");
	await expect(t.mutation(api.galleries.reorderImages, { updates })).rejects.toThrow();
	expect(await storedIds()).toEqual(moved);

	// The last order wins for a repeated id, even when it equals the order stored before the call.
	await reorder([{ id: moved[0], order: 60 }, { id: moved[0], order: 0 }]);
	expect(await storedIds()).toEqual(moved);
});
