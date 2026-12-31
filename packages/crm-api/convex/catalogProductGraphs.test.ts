/// <reference types="vite/client" />
// @vitest-environment edge-runtime

import { describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import * as catalogProductGraphsModule from "./catalogProductGraphs";
import { checksumCatalogProductGraphV2Draft } from "./helpers/catalogProductGraphChecksum";
import type { CatalogProductKind } from "./helpers/catalogProductValidators";
import {
	SITE_A,
	SITE_B,
	createGraph,
	graphDraft,
	graphRows,
	insertV1Product,
	saveGraph,
	setup,
	slugFor,
	storedCounts,
} from "../test/catalogProductGraphFixtures";

const modules = import.meta.glob("./**/*.ts");

describe("dormant private catalog product graph V2", () => {
	test("gates V2 writers by product-kind policy while retaining cleanup reads", async () => {
		const fixture = await setup(modules);
		const digitalDraft = graphDraft("digital_download", fixture, "policy-download");
		const created = await createGraph(
			fixture.adminA,
			SITE_A.siteUrl,
			"policy-download",
			digitalDraft,
		);
		await fixture.t.mutation(internal.platform.setCatalogProductKinds, {
			siteUrl: SITE_A.siteUrl,
			catalogProductKinds: ["print"],
		});

		await expect(createGraph(
			fixture.adminA,
			SITE_A.siteUrl,
			"policy-tapestry",
			graphDraft("tapestry", fixture, "policy-tapestry"),
		)).rejects.toThrow(/catalog tapestry products are not enabled/i);
		await expect(fixture.adminA.query(api.catalogProductGraphs.listForEditor, {
			siteUrl: SITE_A.siteUrl,
			productKind: "digital_download",
		})).resolves.toMatchObject([{
			productId: created.productId,
			productKind: "digital_download",
		}]);
		await expect(fixture.adminA.query(api.catalogProductGraphs.getEditorState, {
			productId: created.productId,
		})).resolves.toMatchObject({
			productId: created.productId,
			productKind: "digital_download",
		});
		await expect(saveGraph(
			fixture.adminA,
			created.productId,
			{ ...digitalDraft, title: "Blocked download edit" },
			created.revisionId,
		)).rejects.toThrow(/catalog digital_download products are not enabled/i);
		await expect(fixture.adminA.mutation(
			api.catalogProductGraphs.replaceDraftPrivateAsset,
			{
				productId: created.productId,
				expectedDraftRevisionId: created.revisionId,
				relation: {
					kind: "paid_digital_file",
					relationKey: "download",
					assetId: fixture.paidA2,
				},
			},
		)).rejects.toThrow(/catalog digital_download products are not enabled/i);
		await expect(fixture.adminA.mutation(api.catalogProductGraphs.discardDraft, {
			productId: created.productId,
			draftRevisionId: created.revisionId,
		})).rejects.toThrow(/catalog digital_download products are not enabled/i);

		await fixture.t.mutation(internal.platform.setCatalogProductKinds, {
			siteUrl: SITE_A.siteUrl,
			catalogProductKinds: [
				"print",
				"print_set",
				"zine", "postcard",
				"tapestry",
				"digital_download",
				"merchandise",
			],
		});
		expect(await fixture.adminA.query(api.catalogProductGraphs.getEditorState, {
			productId: created.productId,
		})).toMatchObject({ productId: created.productId, productKind: "digital_download" });
	});

	test("fails closed when the tenant product-kind policy is missing", async () => {
		const fixture = await setup(modules);
		await fixture.t.run(async (ctx) => {
			const row = await ctx.db
				.query("platformClients")
				.withIndex("by_siteUrl", (query) => query.eq("siteUrl", SITE_A.siteUrl))
				.unique();
			if (!row) throw new Error("Missing platform fixture");
			await ctx.db.patch(row._id, { catalogProductKinds: undefined });
		});
		await expect(createGraph(
			fixture.adminA,
			SITE_A.siteUrl,
			"missing-policy",
			graphDraft("print", fixture, "missing-policy"),
		)).rejects.toThrow(/catalog product policy is not configured/i);
	});

	test("fails closed when a tenant site key resolves to duplicate platform rows", async () => {
		const fixture = await setup(modules);
		const draft = graphDraft("print", fixture, "before-duplicate");
		const created = await createGraph(fixture.adminA, SITE_A.siteUrl, "before-duplicate", draft);
		await fixture.t.run(async (ctx) => {
			await ctx.db.insert("platformClients", {
				name: "duplicate-site-a",
				email: SITE_A.email,
				siteUrl: SITE_A.siteUrl,
				tier: "full",
				subscriptionStatus: "active",
				adminEmails: [SITE_A.email],
				role: "client",
			});
		});

		const duplicateTenant = /unique|more than one/i;
		await expect(createGraph(
			fixture.adminA,
			SITE_A.siteUrl,
			"after-duplicate",
			graphDraft("print", fixture, "after-duplicate"),
		)).rejects.toThrow(duplicateTenant);
		await expect(fixture.adminA.query(api.catalogProductGraphs.getEditorState, {
			productId: created.productId,
		})).rejects.toThrow(duplicateTenant);
		await expect(saveGraph(
			fixture.adminA,
			created.productId,
			{ ...draft, title: "Blocked" },
			created.revisionId,
		)).rejects.toThrow(duplicateTenant);
		await expect(fixture.adminA.mutation(api.catalogProductGraphs.discardDraft, {
			productId: created.productId,
			draftRevisionId: created.revisionId,
		})).rejects.toThrow(duplicateTenant);
	});

	test("round-trips every product kind and lists only the requested kind", async () => {
		const fixture = await setup(modules);
		const kinds: CatalogProductKind[] = [
			"print",
			"print_set",
			"zine", "postcard",
			"tapestry",
			"digital_download",
			"merchandise",
		];
		for (const kind of kinds) {
			const draft = graphDraft(kind, fixture, kind);
			const expectedSlug = slugFor(kind);
			const created = await createGraph(fixture.adminA, SITE_A.siteUrl, `product-${kind}`, draft);
			const editor = await fixture.adminA.query(api.catalogProductGraphs.getEditorState, {
				productId: created.productId,
			});
			expect(editor).toMatchObject({
				productId: created.productId,
				productKey: `product-${kind}`,
				productKind: kind,
				graphVersion: 2,
				slug: expectedSlug,
				draft: {
					revisionId: created.revisionId,
					schemaVersion: 2,
					productKind: kind,
					draft: { productKind: kind, slug: expectedSlug },
				},
				published: null,
				publishedAt: null,
			});
			const listed = await fixture.adminA.query(api.catalogProductGraphs.listForEditor, {
				siteUrl: SITE_A.siteUrl,
				productKind: kind,
			});
			expect(listed).toEqual([
				expect.objectContaining({
					productId: created.productId,
					productKind: kind,
					graphVersion: 2,
				}),
			]);
		}
		const safe = JSON.stringify(await fixture.adminA.query(
			api.catalogProductGraphs.getEditorState,
			{ productId: (await fixture.adminA.query(api.catalogProductGraphs.listForEditor, {
				siteUrl: SITE_A.siteUrl,
				productKind: "print_set",
			}))[0]!.productId },
		));
		expect(safe).not.toMatch(/privateObjectKey|sha256|provenance|verifiedBy|createdBy|master\.webp/);
	});

	test("requires authentication and stored tenant membership for every graph operation", async () => {
		const fixture = await setup(modules);
		const draft = graphDraft("print", fixture, "auth-print");
		await expect(fixture.t.mutation(api.catalogProductGraphs.createDraft, {
			siteUrl: SITE_A.siteUrl,
			productKey: "anonymous",
			draft,
		})).rejects.toThrow(/not authenticated/i);
		await expect(createGraph(fixture.adminB, SITE_A.siteUrl, "foreign", draft))
			.rejects.toThrow(/not authorized/i);
		const created = await createGraph(fixture.adminA, SITE_A.siteUrl, "owned", draft);
		await expect(fixture.t.query(api.catalogProductGraphs.getEditorState, {
			productId: created.productId,
		})).rejects.toThrow(/not authenticated/i);
		await expect(fixture.adminB.query(api.catalogProductGraphs.getEditorState, {
			productId: created.productId,
		})).rejects.toThrow(/not authorized/i);
		await expect(saveGraph(fixture.adminB, created.productId, draft, created.revisionId))
			.rejects.toThrow(/not authorized/i);
		const replacement = {
			productId: created.productId,
			expectedDraftRevisionId: created.revisionId,
			relation: {
				kind: "print_source" as const,
				relationKey: "master",
				assetId: fixture.printA2,
			},
		};
		await expect(fixture.t.mutation(
			api.catalogProductGraphs.replaceDraftPrivateAsset,
			replacement,
		)).rejects.toThrow(/not authenticated/i);
		await expect(fixture.adminB.mutation(
			api.catalogProductGraphs.replaceDraftPrivateAsset,
			replacement,
		)).rejects.toThrow(/not authorized/i);
		await expect(fixture.adminB.mutation(api.catalogProductGraphs.discardDraft, {
			productId: created.productId,
			draftRevisionId: created.revisionId,
		})).rejects.toThrow(/not authorized/i);
		await expect(fixture.adminB.query(api.catalogProductGraphs.listForEditor, {
			siteUrl: SITE_A.siteUrl,
			productKind: "print",
		})).rejects.toThrow(/not authorized/i);
	});

	test("deduplicates exact create and save retries without writing another row", async () => {
		const fixture = await setup(modules);
		const firstDraft = graphDraft("print_set", fixture, "retry-set");
		const created = await createGraph(fixture.adminA, SITE_A.siteUrl, "retry-set", firstDraft);
		const afterCreate = await storedCounts(fixture);
		expect(await createGraph(
			fixture.adminA,
			SITE_A.siteUrl,
			"retry-set",
			firstDraft,
		)).toEqual(created);
		expect(await storedCounts(fixture)).toEqual(afterCreate);

		const changed = { ...firstDraft, title: "Changed once" };
		const saved = await saveGraph(
			fixture.adminA,
			created.productId,
			changed,
			created.revisionId,
		);
		const afterSave = await storedCounts(fixture);
		expect(await saveGraph(
			fixture.adminA,
			created.productId,
			changed,
			created.revisionId,
		)).toEqual(saved);
		expect(await storedCounts(fixture)).toEqual(afterSave);
	});

	test("replaces the single private source on a print draft", async () => {
		const fixture = await setup(modules);
		const initial = graphDraft("print", fixture, "replace-print-source");
		const created = await createGraph(
			fixture.adminA,
			SITE_A.siteUrl,
			"replace-print-source",
			initial,
		);
		const replaced = await fixture.adminA.mutation(
			api.catalogProductGraphs.replaceDraftPrivateAsset,
			{
				productId: created.productId,
				expectedDraftRevisionId: created.revisionId,
				relation: {
					kind: "print_source",
					relationKey: "master",
					assetId: fixture.printA2,
				},
			},
		);
		const editor = await fixture.adminA.query(api.catalogProductGraphs.getEditorState, {
			productId: created.productId,
		});
		expect(editor.draft).toMatchObject({
			revisionId: replaced.revisionId,
			draft: {
				...initial,
				printSources: [{ key: "master", order: 0, assetId: fixture.printA2 }],
			},
			printSourceAssets: [{
				relationKey: "master",
				asset: expect.objectContaining({ assetId: fixture.printA2, status: "verified" }),
			}],
		});
	});

	test("replaces one keyed print-set source while preserving the complete immutable graph", async () => {
		const fixture = await setup(modules);
		const initial = graphDraft("print_set", fixture, "replace-set-source");
		const created = await createGraph(
			fixture.adminA,
			SITE_A.siteUrl,
			"replace-set-source",
			initial,
		);
		const historical = await graphRows(fixture, created.revisionId);
		await fixture.t.run(async (ctx) => {
			const product = await ctx.db.get(created.productId);
			if (!product) throw new Error("Missing catalog product fixture");
			await ctx.db.patch(product._id, {
				publishedRevisionId: created.revisionId,
				publishedAt: product.updatedAt,
				publishedBy: "fixture",
			});
		});
		const args = {
			productId: created.productId,
			expectedDraftRevisionId: created.revisionId,
			relation: {
				kind: "print_source" as const,
				relationKey: "member-1-source",
				assetId: fixture.printA3,
			},
		};
		const replaced = await fixture.adminA.mutation(
			api.catalogProductGraphs.replaceDraftPrivateAsset,
			args,
		);
		expect(replaced.revisionId).not.toBe(created.revisionId);
		expect(await graphRows(fixture, created.revisionId)).toEqual(historical);
		const editor = await fixture.adminA.query(api.catalogProductGraphs.getEditorState, {
			productId: created.productId,
		});
		expect(editor.draft?.draft).toEqual({
			...initial,
			printSources: initial.printSources.map((source) =>
				source.key === "member-1-source"
					? { ...source, assetId: fixture.printA3 }
					: source
			),
		});
		expect(editor.published?.revisionId).toBe(created.revisionId);
		expect(editor.draft?.printSourceAssets).toEqual([
			expect.objectContaining({
				relationKey: "member-1-source",
				asset: expect.objectContaining({ assetId: fixture.printA3, status: "verified" }),
			}),
			expect.objectContaining({
				relationKey: "member-2-source",
				asset: expect.objectContaining({ assetId: fixture.printA2, status: "verified" }),
			}),
		]);
		const safe = JSON.stringify(editor);
		expect(safe).not.toMatch(/privateObjectKey|sha256|provenance|verifiedBy|createdBy/);

		const counts = await storedCounts(fixture);
		expect(await fixture.adminA.mutation(
			api.catalogProductGraphs.replaceDraftPrivateAsset,
			args,
		)).toEqual(replaced);
		expect(await storedCounts(fixture)).toEqual(counts);
	});

	test("derives a replacement paid-file version from the verified target", async () => {
		const fixture = await setup(modules);
		const initial = graphDraft("digital_download", fixture, "replace-paid-file");
		const created = await createGraph(
			fixture.adminA,
			SITE_A.siteUrl,
			"replace-paid-file",
			initial,
		);
		const historical = await graphRows(fixture, created.revisionId);
		const replaced = await fixture.adminA.mutation(
			api.catalogProductGraphs.replaceDraftPrivateAsset,
			{
				productId: created.productId,
				expectedDraftRevisionId: created.revisionId,
				relation: {
					kind: "paid_digital_file",
					relationKey: "download",
					assetId: fixture.paidA2,
				},
			},
		);
		expect(await graphRows(fixture, created.revisionId)).toEqual(historical);
		const editor = await fixture.adminA.query(api.catalogProductGraphs.getEditorState, {
			productId: created.productId,
		});
		expect(editor.draft?.draft).toEqual({
			...initial,
			paidFile: { key: "download", assetId: fixture.paidA2, version: "v2" },
		});
		expect(editor.draft?.paidFileAsset).toEqual(expect.objectContaining({
			relationKey: "download",
			asset: expect.objectContaining({
				assetId: fixture.paidA2,
				status: "verified",
				version: "v2",
			}),
		}));
		await expect(fixture.adminA.mutation(
			api.catalogProductGraphs.replaceDraftPrivateAsset,
			{
				productId: created.productId,
				expectedDraftRevisionId: created.revisionId,
				relation: {
					kind: "paid_digital_file",
					relationKey: "download",
					assetId: fixture.paidA,
				},
			},
		)).rejects.toThrow(/conflict/i);
		expect((await fixture.adminA.query(api.catalogProductGraphs.getEditorState, {
			productId: created.productId,
		})).draft?.revisionId).toBe(replaced.revisionId);
	});

	test("rejects incompatible, missing, and foreign private relation replacements", async () => {
		const fixture = await setup(modules);
		const print = await createGraph(
			fixture.adminA,
			SITE_A.siteUrl,
			"replace-boundary-print",
			graphDraft("print", fixture, "replace-boundary-print"),
		);
		const download = await createGraph(
			fixture.adminA,
			SITE_A.siteUrl,
			"replace-boundary-download",
			graphDraft("digital_download", fixture, "replace-boundary-download"),
		);
		const counts = await storedCounts(fixture);
		await expect(fixture.adminA.mutation(
			api.catalogProductGraphs.replaceDraftPrivateAsset,
			{
				productId: print.productId,
				expectedDraftRevisionId: print.revisionId,
				relation: {
					kind: "print_source",
					relationKey: "missing",
					assetId: fixture.printA2,
				},
			},
		)).rejects.toThrow(/relation key must resolve exactly once/i);
		await expect(fixture.adminA.mutation(
			api.catalogProductGraphs.replaceDraftPrivateAsset,
			{
				productId: print.productId,
				expectedDraftRevisionId: print.revisionId,
				relation: {
					kind: "paid_digital_file",
					relationKey: "download",
					assetId: fixture.paidA2,
				},
			},
		)).rejects.toThrow(/digital-download product/i);
		await expect(fixture.adminA.mutation(
			api.catalogProductGraphs.replaceDraftPrivateAsset,
			{
				productId: download.productId,
				expectedDraftRevisionId: download.revisionId,
				relation: {
					kind: "print_source",
					relationKey: "master",
					assetId: fixture.printA2,
				},
			},
		)).rejects.toThrow(/print-family product/i);
		await expect(fixture.adminA.mutation(
			api.catalogProductGraphs.replaceDraftPrivateAsset,
			{
				productId: print.productId,
				expectedDraftRevisionId: print.revisionId,
				relation: {
					kind: "print_source",
					relationKey: "master",
					assetId: fixture.printB,
				},
			},
		)).rejects.toThrow(/verified private asset owned by the same site/i);
		await expect(fixture.adminA.mutation(
			api.catalogProductGraphs.replaceDraftPrivateAsset,
			{
				productId: download.productId,
				expectedDraftRevisionId: download.revisionId,
				relation: {
					kind: "paid_digital_file",
					relationKey: "download",
					assetId: fixture.paidB,
				},
			},
		)).rejects.toThrow(/verified private asset owned by the same site/i);
		await expect(fixture.adminA.mutation(
			api.catalogProductGraphs.replaceDraftPrivateAsset,
			{
				productId: download.productId,
				expectedDraftRevisionId: download.revisionId,
				relation: {
					kind: "paid_digital_file",
					relationKey: "download",
					assetId: fixture.printA as never,
				},
			},
		)).rejects.toThrow();
		await fixture.adminA.mutation(api.catalogProductGraphs.discardDraft, {
			productId: print.productId,
			draftRevisionId: print.revisionId,
		});
		await expect(fixture.adminA.mutation(
			api.catalogProductGraphs.replaceDraftPrivateAsset,
			{
				productId: print.productId,
				expectedDraftRevisionId: print.revisionId,
				relation: {
					kind: "print_source",
					relationKey: "master",
					assetId: fixture.printA2,
				},
			},
		)).rejects.toThrow(/requires an active draft/i);
		expect(await storedCounts(fixture)).toEqual(counts);
	});

	test("keeps old graphs immutable and rejects an optimistic write from a stale pointer", async () => {
		const fixture = await setup(modules);
		const initial = graphDraft("print", fixture, "immutable-print");
		const created = await createGraph(fixture.adminA, SITE_A.siteUrl, "immutable-print", initial);
		const before = await graphRows(fixture, created.revisionId);
		const saved = await saveGraph(
			fixture.adminA,
			created.productId,
			{ ...initial, title: "Replacement graph" },
			created.revisionId,
		);
		expect(saved.revisionId).not.toBe(created.revisionId);
		expect(await graphRows(fixture, created.revisionId)).toEqual(before);
		const counts = await storedCounts(fixture);
		await expect(saveGraph(
			fixture.adminA,
			created.productId,
			{ ...initial, title: "Stale overwrite" },
			created.revisionId,
		)).rejects.toThrow(/conflict/i);
		expect(await storedCounts(fixture)).toEqual(counts);
	});

	test("discards only the active pointer and makes an exact discard replay harmless", async () => {
		const fixture = await setup(modules);
		const draft = graphDraft("digital_download", fixture, "discard-download");
		const created = await createGraph(fixture.adminA, SITE_A.siteUrl, "discard-download", draft);
		const before = await graphRows(fixture, created.revisionId);
		const args = { productId: created.productId, draftRevisionId: created.revisionId };
		expect(await fixture.adminA.mutation(api.catalogProductGraphs.discardDraft, args))
			.toEqual({ productId: created.productId, draftRevisionId: null });
		expect(await fixture.adminA.mutation(api.catalogProductGraphs.discardDraft, args))
			.toEqual({ productId: created.productId, draftRevisionId: null });
		expect(await graphRows(fixture, created.revisionId)).toEqual(before);
		expect(await fixture.adminA.query(api.catalogProductGraphs.getEditorState, {
			productId: created.productId,
		})).toMatchObject({ slug: null, draft: null, published: null });
		const resumed = await saveGraph(
			fixture.adminA,
			created.productId,
			{ ...draft, slug: "resumed-download", title: "Resumed" },
		);
		expect(resumed.revisionId).not.toBe(created.revisionId);
	});

	test("retains discarded graph rows and their private file references", async () => {
		const fixture = await setup(modules);
		const print = await createGraph(
			fixture.adminA,
			SITE_A.siteUrl,
			"retired-print",
			graphDraft("print", fixture, "retired-print"),
		);
		const download = await createGraph(
			fixture.adminA,
			SITE_A.siteUrl,
			"retired-download",
			graphDraft("digital_download", fixture, "retired-download"),
		);
		for (const created of [print, download]) {
			await fixture.adminA.mutation(api.catalogProductGraphs.discardDraft, {
				productId: created.productId,
				draftRevisionId: created.revisionId,
			});
		}
		expect(await graphRows(fixture, print.revisionId)).toMatchObject({
			revision: { _id: print.revisionId },
			printSources: [expect.objectContaining({ assetId: fixture.printA })],
		});
		expect(await graphRows(fixture, download.revisionId)).toMatchObject({
			revision: { _id: download.revisionId },
			digitalFiles: [expect.objectContaining({ assetId: fixture.paidA })],
		});
	});

	test("keeps stored V1 rows out of the V2 API", async () => {
		const fixture = await setup(modules);
		expect(Object.keys(catalogProductGraphsModule).sort()).toEqual([
			"createDraft",
			"discardDraft",
			"getDraftPreview",
			"getEditorState",
			"getPublishedBySlug",
			"listDraftPrivateAssetCandidates",
			"listForEditor",
			"listPublished",
			"listShopCards",
			"publishDraft",
			"remove",
			"replaceDraftPrivateAsset",
			"saveDraft",
			"unpublish",
		]);
		const v1ProductId = await insertV1Product(fixture, "v1-print");
		const v2 = await createGraph(
			fixture.adminA,
			SITE_A.siteUrl,
			"v2-print",
			graphDraft("print", fixture, "v2-print"),
		);
		await expect(fixture.adminA.query(api.catalogProductGraphs.getEditorState, {
			productId: v1ProductId,
		})).rejects.toThrow(/not a v2 graph product/i);
		await expect(fixture.adminA.mutation(
			api.catalogProductGraphs.replaceDraftPrivateAsset,
			{
				productId: v1ProductId,
				expectedDraftRevisionId: v2.revisionId,
				relation: {
					kind: "print_source",
					relationKey: "master",
					assetId: fixture.printA2,
				},
			},
		)).rejects.toThrow(/not a v2 graph product/i);
		expect((await fixture.adminA.query(api.catalogProductGraphs.listForEditor, {
			siteUrl: SITE_A.siteUrl,
			productKind: "print",
		})).map(({ productId }) => productId)).toEqual([v2.productId]);
		const stored = await fixture.t.run(async (ctx) => ({
			product: await ctx.db.get(v2.productId),
			revision: await ctx.db.get(v2.revisionId),
		}));
		expect(stored.product?.graphVersion).toBe(2);
		expect(stored.revision?.schemaVersion).toBe(2);
		expect(stored.product?.publishedRevisionId).toBeUndefined();
		expect(stored.product?.publishedAt).toBeUndefined();
		expect(stored.product?.publishedBy).toBeUndefined();
	});

	test("enforces product keys and slugs across versions and kinds within one tenant", async () => {
		const fixture = await setup(modules);
		await insertV1Product(fixture, "v1-owned-key", "v1-owned-slug");
		await expect(createGraph(
			fixture.adminA,
			SITE_A.siteUrl,
			"v1-owned-key",
			graphDraft("tapestry", fixture, "different-slug"),
		)).rejects.toThrow(/not a v2 graph product|already exists/i);
		await expect(createGraph(
			fixture.adminA,
			SITE_A.siteUrl,
			"different-v2-key",
			graphDraft("tapestry", fixture, "v1-owned-slug"),
		)).rejects.toThrow(/slug.*already exists/i);

		await createGraph(
			fixture.adminA,
			SITE_A.siteUrl,
			"v2-owned-key",
			graphDraft("postcard", fixture, "v2-owned-slug"),
		);
		await expect(createGraph(
			fixture.adminA,
			SITE_A.siteUrl,
			"different-kind-key",
			graphDraft("merchandise", fixture, "v2-owned-slug"),
		)).rejects.toThrow(/slug.*already exists/i);

		const crossTenant = graphDraft("postcard", {
			...fixture,
			webA: fixture.webB,
			webA2: fixture.webB,
			printA: fixture.printB,
			printA2: fixture.printB,
			paidA: fixture.paidB,
		}, "v2-owned-slug");
		expect(await createGraph(
			fixture.adminB,
			SITE_B.siteUrl,
			"v2-owned-key",
			crossTenant,
		)).toMatchObject({ productId: expect.any(String) });
	});

});

test("offboarded tenants retain their published graph but cannot serve the public catalog", async () => {
 const fixture = await setup(modules);
 const created = await createGraph(fixture.adminA, SITE_A.siteUrl, "offline-print", graphDraft("print", fixture, "offline-print"));
 const header = await fixture.t.run(ctx => ctx.db.get(created.productId));
 await fixture.adminA.mutation(api.catalogProductGraphs.publishDraft, { productId: created.productId, expectedDraftRevisionId: created.revisionId, expectedPublishedRevisionId: null, expectedUpdatedAt: header!.updatedAt });
 expect((await fixture.t.query(api.catalogProductGraphs.listPublished, { siteUrl: SITE_A.siteUrl })).length).toBeGreaterThan(0);
 await fixture.t.run(async ctx => {
  const client = await ctx.db.query("platformClients").withIndex("by_siteUrl", q => q.eq("siteUrl", SITE_A.siteUrl)).unique();
  await ctx.db.patch(client!._id, { offboarding: { disabledAt: Date.now(), disabledBy: "test-owner", retainUntil: Date.now() + 90 * 86400000 } });
 });
 expect(await fixture.t.query(api.catalogProductGraphs.listPublished, { siteUrl: SITE_A.siteUrl })).toEqual([]);
 expect(await fixture.t.query(api.catalogProductGraphs.getPublishedBySlug, { siteUrl: SITE_A.siteUrl, slug: slugFor("offline-print") })).toBeNull();
 expect(await fixture.t.run(ctx => ctx.db.get(created.revisionId))).not.toBeNull();
});


test("real-product draft previews expose the safe catalog graph without publishing", async () => {
 const fixture = await setup(modules);
 const draft = graphDraft("zine", fixture, "preview-zine");
 const created = await createGraph(fixture.adminA, SITE_A.siteUrl, "preview-zine", draft);
 const args = { siteUrl: SITE_A.siteUrl, productId: created.productId, draftRevisionId: created.revisionId };
 expect(await fixture.adminA.query(api.catalogProductGraphs.getDraftPreview, args)).toMatchObject({ productKind: "zine", title: draft.title });
 expect(await fixture.t.query(api.catalogProductGraphs.listPublished, { siteUrl: SITE_A.siteUrl })).toEqual([]);
 await expect(fixture.adminB.query(api.catalogProductGraphs.getDraftPreview, args)).rejects.toThrow("Not authorized");
});
