/// <reference types="vite/client" />
// @vitest-environment edge-runtime
import { expect, test, vi } from "vitest";
import { adaptConvexIndex, adaptConvexShopCards } from "$lib/server/convexShopAdapter";
import { api } from "../../../../packages/crm-api/convex/_generated/api";
import type { CatalogProductGraphV2Draft } from "../../../../packages/crm-api/convex/helpers/catalogProductGraphValidators";
import {
	createGraph,
	graphDraft,
	SITE_A,
	saveGraph,
	setup,
} from "../../../../packages/crm-api/test/catalogProductGraphFixtures";

vi.mock("$env/dynamic/private", () => ({ env: {} }));

const modules = import.meta.glob("../../../../packages/crm-api/convex/**/*.ts");

test("the short card list builds the same shop page as the full catalog", async () => {
	const fixture = await setup(modules);
	const { adminA, t } = fixture;
	const header = async (productId: Awaited<ReturnType<typeof createGraph>>["productId"]) => {
		const value = await t.run(async (ctx) => await ctx.db.get(productId));
		if (!value) throw new Error("Fixture product is missing");
		return value;
	};
	const publish = async (slug: string, draft: CatalogProductGraphV2Draft) => {
		const made = await createGraph(adminA, SITE_A.siteUrl, slug, draft);
		await adminA.mutation(api.catalogProductGraphs.publishDraft, {
			productId: made.productId,
			expectedDraftRevisionId: made.revisionId,
			expectedPublishedRevisionId: null,
			expectedUpdatedAt: (await header(made.productId)).updatedAt,
		});
		return made;
	};

	const kinds = [
		"print",
		"print_set",
		"zine",
		"postcard",
		"tapestry",
		"digital_download",
		"merchandise",
	] as const;
	for (const kind of kinds) {
		const name = (state: string) => `${kind.replace("_", "-")}-${state}`;
		await publish(name("plain"), graphDraft(kind, fixture, name("plain")));
		// Two share a title and have no rank, so only the address decides their order.
		for (const state of ["bare-b", "bare-a"]) {
			await publish(name(state), {
				...graphDraft(kind, fixture, name(state)),
				title: "Untitled",
				description: undefined,
				seoDescription: undefined,
				shopPlacement: { featured: false },
			});
		}
		const featured = await publish(name("featured"), {
			...graphDraft(kind, fixture, name("featured")),
			shopPlacement: { featured: true, orderRank: "a" },
		});
		await saveGraph(
			adminA,
			featured.productId,
			{ ...graphDraft(kind, fixture, name("featured")), title: "Unpublished edit" },
			featured.revisionId,
		);
		await publish(name("sold-out"), {
			...graphDraft(kind, fixture, name("sold-out")),
			saleAvailability: "unavailable",
		});
		const archived = await publish(name("archived"), graphDraft(kind, fixture, name("archived")));
		await adminA.mutation(api.catalogProductGraphs.unpublish, {
			productId: archived.productId,
			expectedDraftRevisionId: archived.revisionId,
			expectedPublishedRevisionId: archived.revisionId,
			expectedUpdatedAt: (await header(archived.productId)).updatedAt,
		});
		await createGraph(adminA, SITE_A.siteUrl, name("draft"), {
			...graphDraft(kind, fixture, name("draft")),
			webMedia: [],
			...(kind === "print_set" ? { printSources: [], setMembers: [] } : {}),
		} as CatalogProductGraphV2Draft);
	}
	// A print set with one member has a single small picture.
	const single = graphDraft("print_set", fixture, "print-set-single");
	single.webMedia = single.webMedia.filter(({ key }) => key !== "member-2-media");
	single.printSources = single.printSources.slice(0, 1);
	single.setMembers = single.setMembers.slice(0, 1);
	await publish("print-set-single", single);
	// A picture narrower than the smallest preset uses its own width.
	await t.run(async (ctx) => {
		const asset = await ctx.db.get(fixture.webA);
		if (!asset) throw new Error("Fixture picture is missing");
		const size = { width: 300, height: 200 };
		await ctx.db.patch(fixture.webA, {
			source: { ...asset.source, ...size },
			master: { ...asset.master, ...size },
			derivatives: Object.fromEntries(
				Object.entries(asset.derivatives).map(([name, value]) => [name, { ...value, ...size }]),
			) as typeof asset.derivatives,
		});
	});

	const [cards, catalog] = await Promise.all([
		t.query(api.catalogProductGraphs.listShopCards, { siteUrl: SITE_A.siteUrl }),
		t.query(api.catalogProductGraphs.listPublished, { siteUrl: SITE_A.siteUrl }),
	]);
	const page = adaptConvexShopCards(cards);
	// Key order and absent values reach the browser too, so compare more than equality.
	const sent = (value: unknown) => JSON.stringify(value, (_key, item) => item ?? "absent");
	expect(sent(page)).toBe(sent(adaptConvexIndex(catalog)));
	expect([page.products.length, page.printSets.length]).toEqual([24, 5]);
	expect(sent(page)).not.toMatch(/sold-out|archived|-draft|Unpublished edit/);
	expect(page.printSets.find(({ slug }) => slug === "print-set-single")).toMatchObject({
		preview1: expect.stringContaining("/thumb.webp"),
		preview2: undefined,
	});
	expect(page.products[0]?.previewSrcset).toMatch(/thumb\.webp 300w$/);
});
