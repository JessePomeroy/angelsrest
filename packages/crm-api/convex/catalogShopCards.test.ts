/// <reference types="vite/client" />
// @vitest-environment edge-runtime

import { describe, expect, test } from "vitest";
import {
	createGraph,
	type Fixture,
	graphDraft,
	saveGraph,
	SITE_A,
	SITE_B,
	setup,
	workerAssetId,
} from "../test/catalogProductGraphFixtures";
import { api } from "./_generated/api";
import type { MutationCtx } from "./_generated/server";
import type { CatalogProductGraphV2Draft } from "./helpers/catalogProductGraphValidators";
import { CATALOG_PRODUCT_KIND_ORDER } from "./helpers/catalogProductPolicy";

const modules = import.meta.glob("./**/*.ts");

async function publish(fixture: Fixture, draft: CatalogProductGraphV2Draft) {
	const slug = draft.slug;
	if (!slug) throw new Error("Fixture slug is missing");
	const created = await createGraph(fixture.adminA, SITE_A.siteUrl, slug, draft);
	const header = await fixture.t.run(async (ctx) => await ctx.db.get(created.productId));
	if (!header) throw new Error("Fixture product is missing");
	await fixture.adminA.mutation(api.catalogProductGraphs.publishDraft, {
		productId: created.productId,
		expectedDraftRevisionId: created.revisionId,
		expectedPublishedRevisionId: null,
		expectedUpdatedAt: header.updatedAt,
	});
	return created;
}

const cards = async (fixture: Fixture, siteUrl = SITE_A.siteUrl) =>
	await fixture.t.query(api.catalogProductGraphs.listShopCards, { siteUrl });

describe("catalog shop cards", () => {
	test.each(CATALOG_PRODUCT_KIND_ORDER)("shows one %s card and none of its details", async (kind) => {
		const fixture = await setup(modules);
		const draft = graphDraft(kind, fixture);
		await publish(fixture, draft);
		expect(await cards(fixture)).toEqual([{
			productKind: kind,
			title: draft.title,
			slug: draft.slug,
			featured: false,
			orderRank: draft.shopPlacement.orderRank,
			startingPriceCents: draft.variants[0]?.retailPriceCents,
			image: { assetId: workerAssetId("a", 1), width: 3000, height: 2000 },
			printSet: kind === "print_set"
				? {
					description: draft.description,
					memberAssetIds: [workerAssetId("a", 1), workerAssetId("a", 2)],
				}
				: null,
		}]);
	});

	test("prices from the cheapest size on sale and ignores a switched-off one", async () => {
		const fixture = await setup(modules);
		const draft = graphDraft("print", fixture);
		draft.variants = [
			["16x20", 9_000, "enabled"],
			["11x14", 5_500, "enabled"],
			["8x10", 1_000, "disabled"],
		].map(([size, price, status], order) => ({
			key: `size-${order}`,
			order,
			materialOptionKey: "archival-matte",
			sizeOptionKey: String(size),
			retailPriceCents: Number(price),
			status: status === "enabled" ? "enabled" : "disabled",
		}));
		await publish(fixture, draft);
		expect(await cards(fixture)).toMatchObject([{ startingPriceCents: 5_500 }]);
	});

	test("lists only what is on sale, and never an unpublished edit", async () => {
		const fixture = await setup(modules);
		const shown = await publish(fixture, graphDraft("tapestry", fixture, "shown"));
		await saveGraph(
			fixture.adminA,
			shown.productId,
			{ ...graphDraft("tapestry", fixture, "shown"), title: "Private edit" },
			shown.revisionId,
		);
		await publish(fixture, {
			...graphDraft("print", fixture, "sold-out"),
			saleAvailability: "unavailable",
		});
		await createGraph(
			fixture.adminA,
			SITE_A.siteUrl,
			"never-published",
			graphDraft("zine", fixture, "never-published"),
		);
		expect(await cards(fixture)).toMatchObject([{ slug: "shown", title: "Product shown" }]);
		expect(await cards(fixture, SITE_B.siteUrl)).toEqual([]);

		await fixture.t.run(async (ctx) => {
			const client = await ctx.db.query("platformClients")
				.withIndex("by_siteUrl", (query) => query.eq("siteUrl", SITE_A.siteUrl))
				.unique();
			if (!client) throw new Error("Client fixture is missing");
			await ctx.db.patch(client._id, { catalogProductKinds: ["print"] });
		});
		expect(await cards(fixture)).toEqual([]);
	});

	type Published = Awaited<ReturnType<typeof publish>>;
	const damage: Array<[string, RegExp, (ctx: MutationCtx, made: Published, fixture: Fixture) => Promise<void>]> = [
		["an address shared with another product", /unique\(\)|identity ownership/i, async (ctx, made) => {
			const product = await ctx.db.get(made.productId);
			if (!product) throw new Error("Fixture product is missing");
			const { _id, _creationTime, ...copy } = product;
			await ctx.db.insert("catalogProducts", { ...copy, productKey: "copy" });
		}],
		["another product's draft", /revision not found|ownership mismatch/i, async (ctx, made) => {
			const other = await ctx.db.query("catalogProductRevisions").order("desc").first();
			await ctx.db.patch(made.productId, { draftRevisionId: other?._id });
		}],
		["a missing size", /variant count mismatch/i, async (ctx, made) => {
			await ctx.db.patch(made.revisionId, { variantCount: 2 });
		}],
		["no price", /retail price/i, async (ctx, made) => {
			const row = await ctx.db.query("catalogProductVariants")
				.withIndex("by_revisionId_and_order", (q) => q.eq("revisionId", made.revisionId)).unique();
			if (row) await ctx.db.patch(row._id, { retailPriceCents: undefined });
		}],
		["a size that is no longer made", /supported material and size/i, async (ctx, made) => {
			const row = await ctx.db.query("catalogProductVariants")
				.withIndex("by_revisionId_and_order", (q) => q.eq("revisionId", made.revisionId)).unique();
			if (row) await ctx.db.patch(row._id, { sizeOptionKey: "1x1" });
		}],
		["nothing on sale", /enabled variant/i, async (ctx, made) => {
			const row = await ctx.db.query("catalogProductVariants")
				.withIndex("by_revisionId_and_order", (q) => q.eq("revisionId", made.revisionId)).unique();
			if (row) await ctx.db.patch(row._id, { status: "disabled" });
		}],
		["no print file", /missing its files/i, async (ctx, made) => {
			await ctx.db.patch(made.revisionId, { printSourceCount: 0 });
		}],
		["no picture", /display media/i, async (ctx, made) => {
			const row = await ctx.db.query("catalogProductMediaPlacements")
				.withIndex("by_revisionId_and_role_and_order", (q) =>
					q.eq("revisionId", made.revisionId).eq("role", "primary")).unique();
			if (row) await ctx.db.delete(row._id);
		}],
		["a picture without a description", /display media/i, async (ctx, made) => {
			const row = await ctx.db.query("catalogProductMediaPlacements")
				.withIndex("by_revisionId_and_role_and_order", (q) =>
					q.eq("revisionId", made.revisionId).eq("role", "primary")).unique();
			if (row) await ctx.db.patch(row._id, { altText: undefined });
		}],
		["its first picture missing", /display media/i, async (ctx, made) => {
			const row = await ctx.db.query("catalogProductMediaPlacements")
				.withIndex("by_revisionId_and_role_and_order", (q) =>
					q.eq("revisionId", made.revisionId).eq("role", "primary")).unique();
			if (row) await ctx.db.patch(row._id, { order: 1 });
		}],
		["a picture being deleted", /ready web asset/i, async (ctx, _made, fixture) => {
			await ctx.db.patch(fixture.webA, { status: "deleting" });
		}],
		["another site's picture", /owned by the same site/i, async (ctx, made, fixture) => {
			const row = await ctx.db.query("catalogProductMediaPlacements")
				.withIndex("by_revisionId_and_role_and_order", (q) =>
					q.eq("revisionId", made.revisionId).eq("role", "primary")).unique();
			if (row) await ctx.db.patch(row._id, { assetId: fixture.webB });
		}],
		["no place in the shop", /shop placement/i, async (ctx, made) => {
			const row = await ctx.db.query("catalogProductShopPlacements")
				.withIndex("by_revisionId", (q) => q.eq("revisionId", made.revisionId)).unique();
			if (row) await ctx.db.delete(row._id);
		}],
	];
	test.each(damage)("refuses a product with %s, like the full list", async (_name, message, damaged) => {
		const fixture = await setup(modules);
		const made = await publish(fixture, graphDraft("print", fixture, "damaged"));
		await createGraph(
			fixture.adminA,
			SITE_A.siteUrl,
			"bystander",
			graphDraft("zine", fixture, "bystander"),
		);
		await expect(cards(fixture)).resolves.toHaveLength(1);
		await fixture.t.run(async (ctx) => await damaged(ctx, made, fixture));
		await expect(cards(fixture)).rejects.toThrow(message);
		await expect(fixture.t.query(api.catalogProductGraphs.listPublished, {
			siteUrl: SITE_A.siteUrl,
		})).rejects.toThrow();
	});

	test("refuses a set without members and a download without its file", async () => {
		for (const [kind, field] of [["print_set", "setMemberCount"], ["digital_download", "digitalFileCount"]] as const) {
			const fixture = await setup(modules);
			const made = await publish(fixture, graphDraft(kind, fixture, "damaged"));
			await fixture.t.run(async (ctx) => {
				await ctx.db.patch(made.revisionId, {
					[field]: 0,
					...(kind === "print_set" ? { printSourceCount: 0 } : {}),
				});
			});
			await expect(cards(fixture)).rejects.toThrow(/missing its files/i);
		}
	});
});
