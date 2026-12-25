/// <reference types="vite/client" />
// @vitest-environment edge-runtime
import { convexTest } from "convex-test";
import type { FunctionArgs } from "convex/server";
import { expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const siteUrl = "planning.example.test";
type Selection = NonNullable<FunctionArgs<typeof api.galleries.getImagesPage>["selection"]>;

async function setup() {
	const t = convexTest(schema, modules);
	await t.mutation(internal.platform.seedClient, { siteUrl, name: "Planning", email: "owner@example.test", adminEmails: ["owner@example.test"], tier: "full", subscriptionStatus: "active", role: "client" });
	const admin = t.withIdentity({ subject: "owner", email: "owner@example.test", emailVerified: true });
	const clientId = await admin.mutation(api.crm.createClient, { siteUrl, name: "Visitor", category: "photography" });
	async function gallery(slug: string, count: number, overrides: (index: number) => Partial<Doc<"galleryImages">> = () => ({})) {
		const galleryId = await admin.mutation(api.galleries.create, { siteUrl, clientId, name: slug, slug, downloadEnabled: true, favoritesEnabled: true });
		await admin.mutation(api.galleries.update, { id: galleryId, siteUrl, status: "published" });
		const ids = await t.run(async (ctx) => {
			const inserted: Id<"galleryImages">[] = [];
			for (let index = 0; index < count; index++) {
				inserted.push(await ctx.db.insert("galleryImages", { siteUrl, galleryId, r2Key: `${siteUrl}/${galleryId}/original/${index}.jpg`, filename: `${index}.jpg`,
					pairKey: `${index}`, previewable: true, sizeBytes: 100, width: 10, height: 10, order: index, isFavorite: false, downloadCount: 0, ...overrides(index) }));
			}
			await ctx.db.patch(galleryId, { imageCount: count });
			return inserted;
		});
		const token = await admin.mutation(api.portal.createToken, { siteUrl, clientId, type: "gallery", documentId: galleryId });
		return { access: { galleryId, token }, ids };
	}
	/** Every deployed client: request pages until the server reports the last one. */
	async function plan(access: { galleryId: Id<"galleries">; token: string }, selection: Selection, cursor: string | null = null) {
		const files: string[] = [];
		for (let calls = 1; ; calls++) {
			const result = await t.query(api.galleries.getImagesPage, { ...access, cursor, selection });
			files.push(...result.page.map((image) => image.filename));
			if (result.isDone) return { calls, files };
			cursor = result.continueCursor;
		}
	}
	/** The rows every selection is defined against: the gallery in recipient order. */
	async function inOrder(galleryId: Id<"galleries">, keep: (image: Doc<"galleryImages">) => boolean) {
		return await t.run(async (ctx) => (await ctx.db.query("galleryImages")
			.withIndex("by_galleryId_and_siteUrl_and_order", (q) => q.eq("galleryId", galleryId).eq("siteUrl", siteUrl)).collect())
			.filter(keep).map((image) => image.filename));
	}
	return { t, admin, gallery, plan, inOrder };
}

test("small selections resolve in one call with the gallery's order and duplicate positions intact", async () => {
	const { gallery, plan, inOrder } = await setup();
	// Reversed positions, each shared by three files, as after deletes and re-uploads.
	const { access, ids } = await gallery("reordered", 620, (index) => ({ order: Math.floor((620 - index) / 3), isFavorite: index % 31 === 0 }));
	const chosen = [599, 4, 300, 301, 302, 3, 599].map((index) => ids[index]);

	const favorites = await plan(access, { kind: "favorites" });
	expect(favorites).toEqual({ calls: 1, files: await inOrder(access.galleryId, (image) => image.isFavorite) });
	expect(favorites.files).toHaveLength(20);
	const selected = await plan(access, { kind: "selected", ids: chosen });
	expect(selected).toEqual({ calls: 1, files: await inOrder(access.galleryId, (image) => chosen.includes(image._id)) });
	expect(selected.files).toHaveLength(6);
	expect(await plan(access, { kind: "all", excludedIds: chosen }))
		.toEqual({ calls: 2, files: await inOrder(access.galleryId, (image) => !chosen.includes(image._id)) });
	expect(await plan(access, { kind: "selected", ids: [] })).toEqual({ calls: 1, files: [] });
});

test("selections too large for one call page through the whole gallery", async () => {
	const { t, gallery, plan, inOrder } = await setup();
	const { access, ids } = await gallery("large", 1100, (index) => ({ order: 1100 - index, isFavorite: index < 501 }));
	expect(await plan(access, { kind: "favorites" })).toEqual({ calls: 3, files: await inOrder(access.galleryId, (image) => image.isFavorite) });
	const chosen = ids.slice(0, 501);
	expect(await plan(access, { kind: "selected", ids: chosen })).toEqual({ calls: 3, files: await inOrder(access.galleryId, (image) => chosen.includes(image._id)) });
	// Exactly the limit still fits in one call.
	await t.run(async (ctx) => { await ctx.db.patch(ids[0], { isFavorite: false }); });
	expect(await plan(access, { kind: "favorites" })).toEqual({ calls: 1, files: await inOrder(access.galleryId, (image) => image.isFavorite) });
	expect((await plan(access, { kind: "selected", ids: chosen.slice(1) })).calls).toBe(1);
});

test("a scan started before the deploy continues from its cursor without repeating files", async () => {
	const { t, gallery, plan, inOrder } = await setup();
	const { access, ids } = await gallery("mid-deploy", 120, (index) => ({ isFavorite: index % 10 === 0 }));
	// Unselected pages keep the 48-row scan the previous reader used for every selection.
	const first = await t.query(api.galleries.getImagesPage, { ...access, cursor: null });
	expect(first.page).toHaveLength(48);
	const remaining = await inOrder(access.galleryId, (image) => image.isFavorite && image.order >= 48);
	expect((await plan(access, { kind: "favorites" }, first.continueCursor)).files).toEqual(remaining);
	const chosen = ids.filter((_, index) => index % 10 === 0);
	expect((await plan(access, { kind: "selected", ids: chosen }, first.continueCursor)).files).toEqual(remaining);
});

test("selected ids never return deleted files or files of another gallery or site", async () => {
	const { t, gallery, plan } = await setup();
	const { access, ids } = await gallery("own", 60);
	const other = await gallery("other", 3, () => ({ isFavorite: true }));
	await t.run(async (ctx) => {
		await ctx.db.delete(ids[1]);
		await ctx.db.patch(ids[2], { siteUrl: "foreign.example.test", isFavorite: true });
		await ctx.db.patch(ids[3], { isFavorite: true });
	});
	expect(await plan(access, { kind: "selected", ids: [other.ids[0], ids[5], ids[2], ids[1], ids[0]] })).toEqual({ calls: 1, files: ["0.jpg", "5.jpg"] });
	expect(await plan(access, { kind: "favorites" })).toEqual({ calls: 1, files: ["3.jpg"] });
});

test("one-call selections keep every recipient check", async () => {
	const { t, admin, gallery, plan } = await setup();
	const { access, ids } = await gallery("guarded", 60, () => ({ isFavorite: true }));
	const other = await gallery("elsewhere", 1);
	const selected: Selection = { kind: "selected", ids: [ids[0]] };
	const favorites: Selection = { kind: "favorites" };

	await expect(plan(access, { kind: "selected", ids: Array.from({ length: 2001 }, () => ids[0]) })).rejects.toThrow("Selection is too large");
	for (const selection of [selected, favorites]) await expect(plan({ ...access, token: other.access.token }, selection)).rejects.toThrow("Invalid gallery token");

	await admin.mutation(api.galleries.update, { id: access.galleryId, siteUrl, favoritesEnabled: false });
	await expect(plan(access, favorites)).rejects.toThrow("Favorites are disabled");
	expect((await plan(access, selected)).files).toEqual(["0.jpg"]);
	await admin.mutation(api.galleries.update, { id: access.galleryId, siteUrl, favoritesEnabled: true, downloadEnabled: false });
	for (const selection of [selected, favorites]) await expect(plan(access, selection)).rejects.toThrow("Downloads are disabled");
	await admin.mutation(api.galleries.update, { id: access.galleryId, siteUrl, downloadEnabled: true });

	await t.run(async (ctx) => {
		const row = await ctx.db.query("portalTokens").withIndex("by_token", (q) => q.eq("token", access.token)).unique();
		if (row) await ctx.db.patch(row._id, { expiresAt: Date.now() - 1 });
	});
	for (const selection of [selected, favorites]) await expect(plan(access, selection)).rejects.toThrow("expired");
});
