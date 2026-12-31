/// <reference types="vite/client" />
// @vitest-environment edge-runtime

import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";

import { SITE_A, SITE_B, readyAsset, createWebMediaTenants } from "../test/webMediaFixtures";

const modules = import.meta.glob("./**/*.ts");
const ASSET_A = "123e4567-e89b-42d3-a456-426614174000";
const ASSET_B = "223e4567-e89b-42d3-a456-426614174001";
const ASSET_OTHER_SITE = "323e4567-e89b-42d3-a456-426614174002";

async function setup() {
	const { t, adminA, adminB } = await createWebMediaTenants(modules);
	const [assetA, assetB, assetOtherSite] = await Promise.all([
		adminA.mutation(api.mediaAssets.registerReadyWebAsset, {
			siteUrl: SITE_A.siteUrl,
			asset: readyAsset(SITE_A.siteUrl, ASSET_A),
		}),
		adminA.mutation(api.mediaAssets.registerReadyWebAsset, {
			siteUrl: SITE_A.siteUrl,
			asset: readyAsset(SITE_A.siteUrl, ASSET_B),
		}),
		adminB.mutation(api.mediaAssets.registerReadyWebAsset, {
			siteUrl: SITE_B.siteUrl,
			asset: readyAsset(SITE_B.siteUrl, ASSET_OTHER_SITE),
		}),
	]);
	return { t, adminA, adminB, assetA, assetB, assetOtherSite };
}

function placement(
	key: string,
	assetId: string,
	options: { altText?: string } = {},
) {
	return {
		key,
		assetId: assetId as Id<"mediaAssets">,
		altText: options.altText,
		caption: `${key} caption`,
		focalPoint: { x: 0.5, y: 0.4 },
	};
}

describe("tenant-scoped portfolio gallery revisions", () => {
	test("requires authentication, site membership, and same-tenant ready assets", async () => {
		const { t, adminA, adminB, assetA, assetOtherSite } = await setup();
		await expect(t.mutation(api.portfolioGalleries.saveDraft, {
			siteUrl: SITE_A.siteUrl,
			draft: { slug: "work", placements: [] },
		})).rejects.toThrow(/Not authenticated/);
		await expect(adminB.mutation(api.portfolioGalleries.saveDraft, {
			siteUrl: SITE_A.siteUrl,
			draft: { slug: "work", placements: [] },
		})).rejects.toThrow(/Not authorized/);
		await expect(adminA.mutation(api.portfolioGalleries.saveDraft, {
			siteUrl: SITE_A.siteUrl,
			draft: {
				slug: "work",
				placements: [placement("other-site", assetOtherSite.id)],
			},
		})).rejects.toThrow(/same site/);

		const created = await adminA.mutation(api.portfolioGalleries.saveDraft, {
			siteUrl: SITE_A.siteUrl,
			draft: { slug: "work", placements: [placement("local", assetA.id)] },
		});
		await expect(adminB.query(api.portfolioGalleries.getEditorState, {
			galleryId: created.galleryId,
		})).rejects.toThrow(/Not authorized/);
	});

	test("keeps one ordered copy of an unpublished draft and deduplicates identical autosave retries", async () => {
		const { t, adminA, assetA, assetB } = await setup();
		const first = await adminA.mutation(api.portfolioGalleries.saveDraft, {
			siteUrl: SITE_A.siteUrl,
			draft: {
				title: "First draft",
				slug: "work",
				placements: [
					placement("one", assetA.id),
					placement("two", assetB.id),
				],
			},
		});
		const secondDraft = {
			title: "Second draft",
			slug: "work",
			placements: [
				placement("two", assetB.id),
				placement("one", assetA.id),
			],
		};
		const second = await adminA.mutation(api.portfolioGalleries.saveDraft, {
			siteUrl: SITE_A.siteUrl,
			galleryId: first.galleryId,
			expectedDraftRevisionId: first.revisionId,
			draft: secondDraft,
		});
		const retry = await adminA.mutation(api.portfolioGalleries.saveDraft, {
			siteUrl: SITE_A.siteUrl,
			galleryId: first.galleryId,
			expectedDraftRevisionId: first.revisionId,
			draft: secondDraft,
		});
		expect(retry).toEqual(second);
		await expect(adminA.mutation(api.portfolioGalleries.saveDraft, {
			siteUrl: SITE_A.siteUrl,
			galleryId: first.galleryId,
			expectedDraftRevisionId: first.revisionId,
			draft: { ...secondDraft, title: "Stale overwrite" },
		})).rejects.toThrow(/draft conflict/);

		const stored = await t.run(async (ctx) => ({
			revisions: await ctx.db.query("portfolioGalleryRevisions").take(3),
			placements: await ctx.db.query("portfolioPlacements").take(5),
		}));
		expect(stored.revisions).toHaveLength(1);
		expect(stored.placements).toHaveLength(2);
		const secondPlacements = stored.placements.sort((a, b) => a.order - b.order);
		expect(secondPlacements.map((item) => item.placementKey)).toEqual(["two", "one"]);
	});

	test("keeps drafts private and requires accessibility review before publication", async () => {
		const { adminA, assetA } = await setup();
		const incomplete = await adminA.mutation(api.portfolioGalleries.saveDraft, {
			siteUrl: SITE_A.siteUrl,
			draft: {
				title: "Selected work",
				description: "A deliberate sequence.",
				slug: "selected-work",
				placements: [placement("hero", assetA.id)],
			},
		});
		expect(await adminA.query(api.portfolioGalleries.getPublishedBySlug, {
			siteUrl: SITE_A.siteUrl,
			slug: "selected-work",
		})).toBeNull();
		await expect(adminA.mutation(api.portfolioGalleries.publish, {
			galleryId: incomplete.galleryId,
			draftRevisionId: incomplete.revisionId,
		})).rejects.toThrow(/needs alt text/);

		const complete = await adminA.mutation(api.portfolioGalleries.saveDraft, {
			siteUrl: SITE_A.siteUrl,
			galleryId: incomplete.galleryId,
			expectedDraftRevisionId: incomplete.revisionId,
			draft: {
				title: " Selected work ",
				description: " A deliberate sequence. ",
				slug: "selected-work",
				placements: [placement("hero", assetA.id, { altText: "Portrait in window light" })],
			},
		});
		await adminA.mutation(api.portfolioGalleries.publish, {
			galleryId: complete.galleryId,
			draftRevisionId: complete.revisionId,
		});
		const published = await adminA.query(api.portfolioGalleries.getPublishedBySlug, {
			siteUrl: SITE_A.siteUrl,
			slug: "selected-work",
		});
		expect(published).toMatchObject({
			title: "Selected work",
			description: "A deliberate sequence.",
			placements: [{
				key: "hero",
				order: 0,
				altText: "Portrait in window light",
				asset: { assetId: ASSET_A },
			}],
		});
		const serialized = JSON.stringify(published);
		expect(serialized).not.toContain("master.webp");
		expect(serialized).not.toContain("originalFilename");
		expect(serialized).not.toContain("createdBy");
		const portfolio = await adminA.query(
			api.portfolioGalleries.listPublishedWithPlacements,
			{ siteUrl: SITE_A.siteUrl },
		);
		expect(portfolio).toEqual([published]);
		expect(await adminA.query(api.portfolioGalleries.listPublishedSummaries, { siteUrl: SITE_A.siteUrl })).toEqual([{
			title: "Selected work", slug: "selected-work",
			preview: { assetId: ASSET_A, card: readyAsset(SITE_A.siteUrl, ASSET_A).derivatives.card },
		}]);
		expect(await adminA.query(api.portfolioGalleries.listPublishedSummaries, { siteUrl: SITE_B.siteUrl })).toEqual([]);
		expect(
			await adminA.query(api.portfolioGalleries.listPublishedWithPlacements, {
				siteUrl: SITE_B.siteUrl,
			}),
		).toEqual([]);
	});

	test("keeps the published revision live until a newer accessible draft is published", async () => {
		const { adminA, assetA } = await setup();
		const first = await adminA.mutation(api.portfolioGalleries.saveDraft, {
			siteUrl: SITE_A.siteUrl,
			draft: {
				title: "Published title",
				slug: "work",
				placements: [placement("one", assetA.id, { altText: "First image" })],
			},
		});
		await adminA.mutation(api.portfolioGalleries.publish, {
			galleryId: first.galleryId,
			draftRevisionId: first.revisionId,
		});
		await adminA.mutation(api.portfolioGalleries.saveDraft, {
			siteUrl: SITE_A.siteUrl,
			galleryId: first.galleryId,
			expectedDraftRevisionId: first.revisionId,
			draft: {
				title: "Unpublished title",
				slug: "work",
				placements: [placement("one", assetA.id, { altText: "First image" })],
			},
		});
		const published = await adminA.query(api.portfolioGalleries.getPublishedBySlug, {
			siteUrl: SITE_A.siteUrl,
			slug: "work",
		});
		expect(published?.title).toBe("Published title");
	});

	test.each([false, true])("publishing a hidden gallery makes the requested revision public (new draft=%s)", async (newDraft) => {
		const { adminA, assetA } = await setup();
		const initial = await adminA.mutation(api.portfolioGalleries.saveDraft, {
			siteUrl: SITE_A.siteUrl,
			draft: { title: "Saved gallery", slug: "republish", placements: [placement("one", assetA.id, { altText: "Portrait" })] },
		});
		await adminA.mutation(api.portfolioGalleries.publish, { galleryId: initial.galleryId, draftRevisionId: initial.revisionId });
		await adminA.mutation(api.portfolioGalleries.setVisibility, { galleryId: initial.galleryId, isVisible: false });
		const saved = newDraft ? await adminA.mutation(api.portfolioGalleries.saveDraft, {
			siteUrl: SITE_A.siteUrl, galleryId: initial.galleryId, expectedDraftRevisionId: initial.revisionId,
			draft: { title: "Updated gallery", slug: "republish", placements: [placement("one", assetA.id, { altText: "Portrait" })] },
		}) : initial;
		expect(await adminA.query(api.portfolioGalleries.getPublishedBySlug, { siteUrl: SITE_A.siteUrl, slug: "republish" })).toBeNull();
		await adminA.mutation(api.portfolioGalleries.publish, { galleryId: initial.galleryId, draftRevisionId: saved.revisionId });
		expect(await adminA.query(api.portfolioGalleries.getPublishedBySlug, { siteUrl: SITE_A.siteUrl, slug: "republish" })).toMatchObject({ title: newDraft ? "Updated gallery" : "Saved gallery" });
		const state = await adminA.query(api.portfolioGalleries.getEditorState, { galleryId: initial.galleryId });
		expect(state).toMatchObject({ isVisible: true, draft: { revisionId: saved.revisionId }, published: { revisionId: saved.revisionId } });
	});

	test("hides and restores a gallery before permanently removing only its gallery records", async () => {
		const { t, adminA, adminB, assetA } = await setup();
		const draft = await adminA.mutation(api.portfolioGalleries.saveDraft, {
			siteUrl: SITE_A.siteUrl,
			draft: {
				title: "Private when needed",
				slug: "private-when-needed",
				placements: [placement("one", assetA.id, { altText: "Portrait" })],
			},
		});
		await adminA.mutation(api.portfolioGalleries.publish, {
			galleryId: draft.galleryId,
			draftRevisionId: draft.revisionId,
		});
		await expect(adminB.mutation(api.portfolioGalleries.setVisibility, {
			galleryId: draft.galleryId,
			isVisible: false,
		})).rejects.toThrow(/Not authorized/);
		await adminA.mutation(api.portfolioGalleries.setVisibility, {
			galleryId: draft.galleryId,
			isVisible: false,
		});
		expect(await adminA.query(api.portfolioGalleries.getPublishedBySlug, {
			siteUrl: SITE_A.siteUrl,
			slug: "private-when-needed",
		})).toBeNull();
		await adminA.mutation(api.portfolioGalleries.setVisibility, {
			galleryId: draft.galleryId,
			isVisible: true,
		});
		expect(await adminA.query(api.portfolioGalleries.getPublishedBySlug, {
			siteUrl: SITE_A.siteUrl,
			slug: "private-when-needed",
		})).not.toBeNull();

		await adminA.mutation(api.portfolioGalleries.remove, { galleryId: draft.galleryId });
		expect(await adminA.query(api.portfolioGalleries.listForEditor, {
			siteUrl: SITE_A.siteUrl,
		})).toEqual([]);
		const stored = await t.run(async (ctx) => ({
			gallery: await ctx.db.get(draft.galleryId),
			revision: await ctx.db.get(draft.revisionId),
			placements: await ctx.db.query("portfolioPlacements").collect(),
			retired: await ctx.db.query("retiredPortfolioGalleryIdentities").unique(),
			asset: await ctx.db.get(assetA.id),
		}));
		expect(stored).toMatchObject({
			gallery: null,
			revision: null,
			placements: [],
			retired: { slug: "private-when-needed", galleryId: draft.galleryId },
			asset: {},
		});
		await expect(adminA.mutation(api.portfolioGalleries.saveDraft, {
			siteUrl: SITE_A.siteUrl,
			draft: { slug: "private-when-needed", placements: [] },
		})).rejects.toThrow(/slug.*retired/i);
	});

	test("bounds the aggregate public projection before another gallery can publish", async () => {
		const { t, adminA, assetA, assetB } = await setup();
		const first = await adminA.mutation(api.portfolioGalleries.saveDraft, {
			siteUrl: SITE_A.siteUrl,
			draft: {
				title: "First",
				slug: "first",
				placements: [placement("first", assetA.id, { altText: "First image" })],
			},
		});
		await adminA.mutation(api.portfolioGalleries.publish, {
			galleryId: first.galleryId,
			draftRevisionId: first.revisionId,
		});
		const second = await adminA.mutation(api.portfolioGalleries.saveDraft, {
			siteUrl: SITE_A.siteUrl,
			draft: {
				title: "Second",
				slug: "second",
				placements: [placement("second", assetB.id, { altText: "Second image" })],
			},
		});
		await t.run(async (ctx) => {
			await ctx.db.patch(first.revisionId, { placementCount: 500 });
		});
		await expect(adminA.mutation(api.portfolioGalleries.publish, {
			galleryId: second.galleryId,
			draftRevisionId: second.revisionId,
		})).rejects.toThrow(/cannot exceed 500 images/);

		await t.run(async (ctx) => {
			await ctx.db.patch(first.revisionId, { placementCount: 501 });
		});
		await expect(adminA.query(api.portfolioGalleries.listPublishedWithPlacements, {
			siteUrl: SITE_A.siteUrl,
		})).rejects.toThrow(/image limit exceeded/);
	});

	test("locks a published slug until redirect history is implemented", async () => {
		const { adminA, assetA } = await setup();
		const draft = await adminA.mutation(api.portfolioGalleries.saveDraft, {
			siteUrl: SITE_A.siteUrl,
			draft: {
				title: "Work",
				slug: "work",
				placements: [placement("one", assetA.id, { altText: "First image" })],
			},
		});
		await adminA.mutation(api.portfolioGalleries.publish, {
			galleryId: draft.galleryId,
			draftRevisionId: draft.revisionId,
		});
		await expect(adminA.mutation(api.portfolioGalleries.saveDraft, {
			siteUrl: SITE_A.siteUrl,
			galleryId: draft.galleryId,
			expectedDraftRevisionId: draft.revisionId,
			draft: {
				title: "Work",
				slug: "new-work",
				placements: [placement("one", assetA.id, { altText: "First image" })],
			},
		})).rejects.toThrow(/redirect support/);
	});

	test("requires and preserves one deliberate whole-site gallery order", async () => {
		const { adminA, assetA, assetB } = await setup();
		const first = await adminA.mutation(api.portfolioGalleries.saveDraft, {
			siteUrl: SITE_A.siteUrl,
			draft: {
				title: "First",
				slug: "first",
				placements: [placement("first", assetA.id, { altText: "First image" })],
			},
		});
		const second = await adminA.mutation(api.portfolioGalleries.saveDraft, {
			siteUrl: SITE_A.siteUrl,
			draft: {
				title: "Second",
				slug: "second",
				placements: [placement("second", assetB.id, { altText: "Second image" })],
			},
		});
		await adminA.mutation(api.portfolioGalleries.publish, {
			galleryId: first.galleryId,
			draftRevisionId: first.revisionId,
		});
		await adminA.mutation(api.portfolioGalleries.publish, {
			galleryId: second.galleryId,
			draftRevisionId: second.revisionId,
		});
		await expect(adminA.mutation(api.portfolioGalleries.reorder, {
			siteUrl: SITE_A.siteUrl,
			galleryIds: [second.galleryId],
		})).rejects.toThrow(/every site gallery/);
		await adminA.mutation(api.portfolioGalleries.reorder, {
			siteUrl: SITE_A.siteUrl,
			galleryIds: [second.galleryId, first.galleryId],
		});
		const galleries = await adminA.query(api.portfolioGalleries.listForEditor, {
			siteUrl: SITE_A.siteUrl,
		});
		expect(galleries.map((gallery) => gallery.galleryId)).toEqual([
			second.galleryId,
			first.galleryId,
		]);
		const published = await adminA.query(
			api.portfolioGalleries.listPublishedWithPlacements,
			{ siteUrl: SITE_A.siteUrl },
		);
		expect(published.map((gallery) => gallery.galleryId)).toEqual([
			second.galleryId,
			first.galleryId,
		]);
	});
});

test("summary reads only the first published image and enforces its ownership and visibility", async () => {
	const { t, adminA, assetA, assetB } = await setup();
	const saved = await adminA.mutation(api.portfolioGalleries.saveDraft, {
		siteUrl: SITE_A.siteUrl,
		draft: { title: "Summary fixture", slug: "summary-fixture", placements: [
			placement("first", assetA.id, { altText: "First" }), placement("second", assetB.id, { altText: "Second" }),
		] },
	});
	await adminA.mutation(api.portfolioGalleries.publish, { galleryId: saved.galleryId, draftRevisionId: saved.revisionId });
	// A missing unrelated detail asset must not force an index read of the whole gallery.
	await t.run(async (ctx) => { await ctx.db.delete(assetB.id); });
	const result = await t.query(api.portfolioGalleries.listPublishedSummaries, { siteUrl: SITE_A.siteUrl });
	expect(result).toHaveLength(1);
	expect(Object.keys(result[0]).sort()).toEqual(["preview", "slug", "title"]);
	await t.run(async (ctx) => { await ctx.db.patch(assetA.id, { siteUrl: SITE_B.siteUrl }); });
	await expect(t.query(api.portfolioGalleries.listPublishedSummaries, { siteUrl: SITE_A.siteUrl })).rejects.toThrow("same site");
	await t.run(async (ctx) => { await ctx.db.patch(saved.galleryId, { isVisible: false }); });
	expect(await t.query(api.portfolioGalleries.listPublishedSummaries, { siteUrl: SITE_A.siteUrl })).toEqual([]);
});

test("real-site Portfolio previews are revision-bound and navigation reads only a collection cover", async () => {
 const { t, adminA, adminB, assetA, assetB } = await setup();
 const draft = await adminA.mutation(api.portfolioGalleries.saveDraft, { siteUrl: SITE_A.siteUrl, draft: { title: "Night walks", slug: "night-walks", placements: [placement("first", assetA.id, { altText: "First photograph" }), placement("second", assetB.id, { altText: "Second photograph" })] } });
 const args = { siteUrl: SITE_A.siteUrl, galleryId: draft.galleryId, draftRevisionId: draft.revisionId };
 expect((await adminA.query(api.portfolioGalleries.getDraftPreview, args)).placements).toHaveLength(2);
 expect(await t.query(api.portfolioGalleries.listPublishedNavigation, { siteUrl: SITE_A.siteUrl })).toEqual([]);
 await expect(adminB.query(api.portfolioGalleries.getDraftPreview, args)).rejects.toThrow("Not authorized");
 await expect(t.query(api.portfolioGalleries.getDraftPreview, args)).rejects.toThrow("Not authenticated");
 await adminA.mutation(api.portfolioGalleries.publish, { galleryId: draft.galleryId, draftRevisionId: draft.revisionId });
 const navigation = await t.query(api.portfolioGalleries.listPublishedNavigation, { siteUrl: SITE_A.siteUrl });
 expect(navigation).toMatchObject([{ slug: "night-walks", placementCount: 2, cover: { assetId: ASSET_A, altText: "First photograph" } }]);
 expect(navigation[0]).not.toHaveProperty("placements");
});

describe("saving changes to a draft in place", () => {
	const CONFLICT = "Portfolio draft conflict: reload before saving or publishing";
	const SLUG = "night-walks";
	type Tenants = Awaited<ReturnType<typeof setup>>;
	type Draft = {
		title?: string;
		slug: string;
		placements: (Omit<ReturnType<typeof placement>, "focalPoint"> & {
			focalPoint?: { x: number; y: number };
		})[];
	};

	async function openGallery() {
		const tenants = await setup();
		const { adminA, assetA, assetB } = tenants;
		const draft: Draft = {
			title: "Night walks",
			slug: SLUG,
			placements: [
				placement("one", assetA.id, { altText: "First" }),
				placement("two", assetB.id, { altText: "Second" }),
			],
		};
		const saved = await adminA.mutation(api.portfolioGalleries.saveDraft, {
			siteUrl: SITE_A.siteUrl,
			draft,
		});
		return { ...tenants, draft, saved };
	}

	function save(
		{ adminA }: Tenants,
		from: { galleryId: Id<"portfolioGalleries">; revisionId: Id<"portfolioGalleryRevisions"> },
		draft: Draft,
	) {
		return adminA.mutation(api.portfolioGalleries.saveDraft, {
			siteUrl: SITE_A.siteUrl,
			galleryId: from.galleryId,
			expectedDraftRevisionId: from.revisionId,
			draft,
		});
	}

	function publish(
		{ adminA }: Tenants,
		saved: { galleryId: Id<"portfolioGalleries">; revisionId: Id<"portfolioGalleryRevisions"> },
	) {
		return adminA.mutation(api.portfolioGalleries.publish, {
			galleryId: saved.galleryId,
			draftRevisionId: saved.revisionId,
		});
	}

	function rows({ t }: Tenants) {
		return t.run(async (ctx) => ({
			gallery: await ctx.db.query("portfolioGalleries").unique(),
			revisions: await ctx.db.query("portfolioGalleryRevisions").take(20),
			placements: await ctx.db.query("portfolioPlacements").take(40),
		}));
	}

	/** The exact stored rows of whatever the gallery currently has published. */
	async function publishedRows(tenants: Tenants) {
		const { gallery, revisions, placements } = await rows(tenants);
		const id = gallery?.publishedRevisionId;
		return {
			revision: revisions.find((revision) => revision._id === id),
			placements: placements.filter((row) => row.revisionId === id),
		};
	}

	test("rewrites only the edited photo and leaves nothing behind", async () => {
		const gallery = await openGallery();
		const before = await rows(gallery);
		const ids = new Set([gallery.saved.revisionId]);
		let { saved, draft } = gallery;
		for (const caption of ["D", "Du", "Dusk"]) {
			draft = { ...draft, placements: [{ ...draft.placements[0], caption }, draft.placements[1]] };
			saved = await save(gallery, saved, draft);
			ids.add(saved.revisionId);
		}
		expect(ids.size).toBe(4);
		const after = await rows(gallery);
		expect(after.revisions).toHaveLength(1);
		expect(after.placements).toEqual([
			{ ...before.placements[0], caption: "Dusk" },
			before.placements[1],
		]);
	});

	test("stores a moved or cleared focal point and the new number of photos", async () => {
		const gallery = await openGallery();
		const { draft } = gallery;
		const [one, two] = draft.placements;
		let { saved } = gallery;
		const stored = async () => {
			const { revisions, placements } = await rows(gallery);
			return {
				count: revisions.map((revision) => revision.placementCount),
				focalPoints: Object.fromEntries(placements
					.map((row) => [row.placementKey, row.focalPoint])),
			};
		};
		const kept = { x: 0.1, y: 0.9 };
		for (const focalPoint of [{ x: 0.2, y: 0.5 }, { x: 0.3, y: 0.5 }, { x: 0.3, y: 0.6 }, undefined]) {
			saved = await save(gallery, saved, {
				...draft,
				placements: [{ ...one, focalPoint }, { ...two, focalPoint: kept }],
			});
			expect(await stored()).toEqual({ count: [2], focalPoints: { one: focalPoint, two: kept } });
		}
		saved = await save(gallery, saved, { ...draft, placements: [two] });
		expect((await stored()).count).toEqual([1]);
		saved = await save(gallery, saved, { ...draft, placements: [one, two] });
		expect((await stored()).count).toEqual([2]);
		await expect(publish(gallery, saved)).resolves.toEqual(saved);
	});

	test("refuses a stale save, publish or preview even after the text returns to what it was", async () => {
		const gallery = await openGallery();
		const { adminA, draft, saved: first } = gallery;
		const second = await save(gallery, first, { ...draft, title: "Other" });
		const third = await save(gallery, second, draft);
		expect(new Set([first.revisionId, second.revisionId, third.revisionId]).size).toBe(3);
		for (const stale of [first, second]) {
			await expect(save(gallery, stale, { ...draft, title: "Stale tab" })).rejects.toThrow(CONFLICT);
			await expect(publish(gallery, stale)).rejects.toThrow(CONFLICT);
			await expect(adminA.query(api.portfolioGalleries.getDraftPreview, {
				siteUrl: SITE_A.siteUrl,
				galleryId: stale.galleryId,
				draftRevisionId: stale.revisionId,
			})).rejects.toThrow("Draft changed. Save and open a new preview.");
		}
		const preview = await adminA.query(api.portfolioGalleries.getDraftPreview, {
			siteUrl: SITE_A.siteUrl,
			galleryId: third.galleryId,
			draftRevisionId: third.revisionId,
		});
		expect(preview).toMatchObject({ revisionId: third.revisionId, title: "Night walks" });
	});

	test("never changes a published version while editing, hiding, or publishing the next one", async () => {
		const gallery = await openGallery();
		const { t, adminA, draft, saved } = gallery;
		const readPublic = () => t.query(api.portfolioGalleries.getPublishedBySlug, {
			siteUrl: SITE_A.siteUrl,
			slug: SLUG,
		});
		// The published row has already been edited in place, so its row id and public id differ.
		const edited = await save(gallery, saved, { ...draft, title: "First release" });
		await publish(gallery, edited);
		const release = await publishedRows(gallery);
		const live = await readPublic();
		expect(live).toMatchObject({ revisionId: edited.revisionId, title: "First release" });

		let latest = edited;
		const [one, two] = draft.placements;
		for (const next of [
			{ ...draft, title: "Second release" },
			{ ...draft, placements: [{ ...one, caption: "New caption" }, two] },
			{ ...draft, placements: [two, one] },
			{ ...draft, placements: [two] },
			{ ...draft, placements: [one, two], title: "Second release" },
		]) {
			latest = await save(gallery, latest, next);
			expect(await publishedRows(gallery)).toEqual(release);
			expect(await readPublic()).toEqual(live);
		}
		// One published copy and one draft copy, however many times it was saved.
		expect((await rows(gallery)).placements).toHaveLength(4);

		await publish(gallery, latest);
		expect(await readPublic()).toMatchObject({ revisionId: latest.revisionId, title: "Second release" });
		const all = await rows(gallery);
		expect(all.revisions).toContainEqual(release.revision);
		for (const placementRow of release.placements) {
			expect(all.placements).toContainEqual(placementRow);
		}

		const secondRelease = await publishedRows(gallery);
		await adminA.mutation(api.portfolioGalleries.setVisibility, {
			galleryId: latest.galleryId,
			isVisible: false,
		});
		await save(gallery, latest, { ...draft, title: "Edited while hidden" });
		expect(await publishedRows(gallery)).toEqual(secondRelease);
	});

	test("reports unpublished changes and a repeated publish the same way for a reused draft", async () => {
		const gallery = await openGallery();
		const { adminA, draft } = gallery;
		const edited = await save(gallery, gallery.saved, { ...draft, title: "Ready" });
		const ids = async () => {
			const state = await adminA.query(api.portfolioGalleries.getEditorState, {
				galleryId: edited.galleryId,
			});
			const [listed] = await adminA.query(api.portfolioGalleries.listForEditor, {
				siteUrl: SITE_A.siteUrl,
			});
			expect([listed.draft?.revisionId, listed.published?.revisionId]).toEqual([
				state.draft?.revisionId,
				state.published?.revisionId,
			]);
			return [state.draft?.revisionId, state.published?.revisionId];
		};
		expect(await ids()).toEqual([edited.revisionId, undefined]);
		expect(await publish(gallery, edited)).toEqual(edited);
		expect(await publish(gallery, edited)).toEqual(edited);
		expect(await ids()).toEqual([edited.revisionId, edited.revisionId]);
		// A tab that was already open keeps working after another one publishes.
		const next = await save(gallery, edited, { ...draft, title: "More" });
		expect(await ids()).toEqual([next.revisionId, edited.revisionId]);
	});

	test("exports the current draft in display order, beside the untouched published version", async () => {
		const gallery = await openGallery();
		const { adminA, draft, saved } = gallery;
		const [one, two] = draft.placements;
		const exported = async () => (await adminA.query(api.contentExport.page, {
			siteUrl: SITE_A.siteUrl,
			family: "portfolio",
			paginationOpts: { numItems: 1, cursor: null },
		})).page[0] as {
			revisions: { id: string; states: string[]; placements: { placementKey: string; order: number }[] }[];
		};
		await publish(gallery, saved);
		const copied = await save(gallery, saved, { ...draft, title: "Reordering" });
		const reordered = await save(gallery, copied, { ...draft, placements: [two, one] });
		const { revisions } = await exported();
		expect(revisions.map((revision) => [
			revision.id,
			revision.states,
			revision.placements.map((row) => [row.placementKey, row.order]),
		])).toEqual([
			[reordered.revisionId, ["draft"], [["two", 0], ["one", 1]]],
			[saved.revisionId, ["published"], [["one", 0], ["two", 1]]],
		]);
	});

	test("protects photos the draft uses and frees the ones it no longer does", async () => {
		const gallery = await openGallery();
		const { adminA, draft, assetB } = gallery;
		const [one, two] = draft.placements;
		const edited = await save(gallery, gallery.saved, { ...draft, title: "Edited in place" });
		const removePhoto = () => adminA.mutation(api.mediaAssets.requestDeletion, {
			siteUrl: SITE_A.siteUrl,
			id: assetB.id,
		});
		await expect(removePhoto()).rejects.toThrow("Media asset is in use by portfolio content");
		const without = await save(gallery, edited, { ...draft, placements: [one] });
		await expect(removePhoto()).resolves.toMatchObject({ status: "deleting" });
		await expect(save(gallery, without, { ...draft, placements: [one, two] }))
			.rejects.toThrow("ready media assets");
		expect((await rows(gallery)).placements).toHaveLength(1);
	});

	test("copies a draft written before in-place saving instead of changing it", async () => {
		const gallery = await openGallery();
		const { t, draft, saved } = gallery;
		await t.run((ctx) => ctx.db.patch(saved.revisionId, { latestSaveId: undefined }));
		const original = await rows(gallery);
		const copied = await save(gallery, saved, { ...draft, title: "First save after the release" });
		await save(gallery, copied, { ...draft, title: "Second save", placements: [draft.placements[1]] });
		const after = await rows(gallery);
		expect(after.revisions).toHaveLength(2);
		expect(after.revisions).toContainEqual(original.revisions[0]);
		expect(after.placements).toHaveLength(3);
		for (const row of original.placements) expect(after.placements).toContainEqual(row);
	});

	test("keeps imported image details with their photo, and drops them when it is replaced", async () => {
		const gallery = await openGallery();
		const { t, draft, assetB } = gallery;
		const [one, two] = draft.placements;
		await t.run(async (ctx) => {
			for await (const row of ctx.db.query("portfolioPlacements")) {
				await ctx.db.patch(row._id, { sourceAssetRef: `source-${row.placementKey}` });
			}
		});
		const moved = await save(gallery, gallery.saved, { ...draft, placements: [two, one] });
		const sources = async () => Object.fromEntries((await rows(gallery)).placements
			.map((row) => [row.placementKey, row.sourceAssetRef]));
		expect(await sources()).toEqual({ one: "source-one", two: "source-two" });
		await save(gallery, moved, { ...draft, placements: [{ ...one, assetId: assetB.id as Id<"mediaAssets"> }] });
		expect(await sources()).toEqual({ one: undefined });
	});

	test("deletes a gallery that has a published version and an edited draft", async () => {
		const gallery = await openGallery();
		const { adminA, draft, saved } = gallery;
		await publish(gallery, saved);
		const copied = await save(gallery, saved, { ...draft, title: "Copied" });
		await save(gallery, copied, { ...draft, title: "Edited in place" });
		await adminA.mutation(api.portfolioGalleries.remove, { galleryId: saved.galleryId });
		expect(await rows(gallery)).toEqual({ gallery: null, revisions: [], placements: [] });
	});
});
