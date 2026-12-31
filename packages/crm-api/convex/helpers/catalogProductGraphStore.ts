import { isPublicSiteOffline } from "./publicSiteAvailability";
import type { PaginationOptions } from "convex/server";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import {
	requireAuth,
	requireDocumentSiteAdminWithClient,
	requireSiteAdmin,
} from "../authHelpers";
import {
	checksumCatalogProductGraphV2Draft,
	insertCatalogProductGraphV2Revision,
	loadCatalogProductGraphV2Revision,
	loadCatalogProductGraphV2RevisionSummary,
	loadCatalogProductGraphV2ShopCard,
	normalizeCatalogProductGraphV2DraftAssets,
	projectCatalogProductGraphV2ForEditor,
	projectCatalogProductGraphV2Public,
	requireCatalogProductGraphV2Product,
} from "./catalogProductGraphData";
import {
	listCatalogPrivateAssetCandidates,
	requireVerifiedPaidFileAssetById,
	requireVerifiedPrintSourceAsset,
} from "./catalogProductGraphAssets";
import {
	type CatalogGraphV2PrivateAssetRelation,
	type CatalogGraphV2PrivateAssetReplacement,
	type CatalogProductGraphV2Draft,
	type CatalogShopCard,
	validateCatalogProductGraphV2Draft,
} from "./catalogProductGraphValidators";
import {
	toEditorSafePaidDigitalFileAsset,
	toEditorSafePrivatePrintSourceAsset,
} from "./catalogPrivateAssetValidators";
import {
	CATALOG_PRODUCT_LIMITS,
	type CatalogProductKind,
	canonicalCatalogSlug,
	validateCatalogProductKey,
	validateCatalogProductSlug,
	validateCatalogTimestamp,
} from "./catalogProductValidators";
import {
	loadCatalogProductKinds,
	requireCatalogProductKindEnabled,
} from "./catalogProductPolicy";

type CatalogContext = QueryCtx | MutationCtx;
type CatalogProduct = Doc<"catalogProducts">;
type CatalogGraphV2Product = CatalogProduct & { graphVersion: 2 };
type CatalogRevisionState = { createdAt: number } | null;
const CATALOG_GRAPH_LIST_PROOF_BATCH = 50;
const CATALOG_PUBLIC_PROJECTION_BATCH = 10;

export async function mapCatalogGraphListInBatches<T, Result>(
	values: T[],
	map: (value: T) => Promise<Result>,
	batchSize = CATALOG_GRAPH_LIST_PROOF_BATCH,
) {
	if (!Number.isSafeInteger(batchSize) || batchSize < 1) {
		throw new Error("Catalog graph batch size must be a positive integer");
	}
	const results: Result[] = [];
	for (let start = 0; start < values.length; start += batchSize) {
		results.push(...await Promise.all(
			values
				.slice(start, start + batchSize)
				.map(map),
		));
	}
	return results;
}

async function getProductByKey(
	ctx: CatalogContext,
	siteUrl: string,
	productKey: string,
) {
	return await ctx.db
		.query("catalogProducts")
		.withIndex("by_siteUrl_and_productKey", (query) =>
			query.eq("siteUrl", siteUrl).eq("productKey", productKey),
		)
		.unique();
}

async function requireAvailableSlug(
	ctx: CatalogContext,
	siteUrl: string,
	slug: string | undefined,
	productId?: Id<"catalogProducts">,
) {
	if (!slug) return;
	const owner = await ctx.db
		.query("catalogProducts")
		.withIndex("by_siteUrl_and_slug", (query) =>
			query.eq("siteUrl", siteUrl).eq("slug", slug),
		)
		.unique();
	if (owner && owner._id !== productId) {
		throw new Error(`Catalog product slug "${slug}" already exists`);
	}
}

async function proveTenantWideCatalogIdentity(
	ctx: CatalogContext,
	product: CatalogGraphV2Product,
) {
	const [keyOwner, slugOwner] = await Promise.all([
		getProductByKey(ctx, product.siteUrl, product.productKey),
		product.slug
			? ctx.db
				.query("catalogProducts")
				.withIndex("by_siteUrl_and_slug", (query) =>
					query.eq("siteUrl", product.siteUrl).eq("slug", product.slug),
				)
				.unique()
			: Promise.resolve(null),
	]);
	if (keyOwner?._id !== product._id || (product.slug && slugOwner?._id !== product._id)) {
		throw new Error("Catalog product identity ownership mismatch");
	}
}

function assertCatalogGraphV2ProductLifecycle(
	product: CatalogGraphV2Product,
	draft: CatalogRevisionState,
	published: CatalogRevisionState,
) {
	assertCatalogPublicationHeader(product);
	const hasPublishedRevision = product.publishedRevisionId !== undefined;
	if (hasPublishedRevision !== (published !== null)) {
		throw new Error("Catalog published revision pointer is inconsistent");
	}
	if ((product.draftRevisionId !== undefined) !== (draft !== null)) {
		throw new Error("Catalog draft revision pointer is inconsistent");
	}

	for (const revision of [draft, published]) {
		if (
			revision
			&& (
				revision.createdAt < product.createdAt
				|| revision.createdAt > product.updatedAt
			)
		) {
			throw new Error("Catalog revision timestamp is outside its product lifecycle");
		}
	}
	if (product.publishedAt !== undefined) {
		validateCatalogTimestamp(product.publishedAt, "Catalog product published timestamp");
		if (
			product.publishedAt < product.createdAt
			|| product.publishedAt > product.updatedAt
		) {
			throw new Error("Catalog product published timestamp is outside its lifecycle");
		}
		if (!published || published.createdAt > product.publishedAt) {
			throw new Error("Catalog published revision postdates publication");
		}
	}
	if (!draft && !published && product.slug !== undefined) {
		throw new Error("Catalog product slug ownership mismatch");
	}
}

async function loadCatalogGraphV2RevisionSummaries(
	ctx: CatalogContext,
	product: CatalogGraphV2Product,
) {
	const [draft, published] = await Promise.all([
		loadCatalogProductGraphV2RevisionSummary(ctx, product, product.draftRevisionId),
		loadCatalogProductGraphV2RevisionSummary(
			ctx,
			product,
			product.publishedRevisionId,
		),
	]);
	assertCatalogGraphV2ProductLifecycle(product, draft, published);
	return { draft, published };
}

function assertExpectedCatalogGraphV2Draft(
	product: CatalogGraphV2Product,
	expectedDraftRevisionId: Id<"catalogProductRevisions"> | undefined,
) {
	if (product.draftRevisionId !== expectedDraftRevisionId) {
		throw new Error("Catalog draft conflict: reload before saving or discarding");
	}
}

type LoadedCatalogProductGraphV2 = NonNullable<
	Awaited<ReturnType<typeof loadCatalogProductGraphV2Revision>>
>;

type CatalogPrivateAssetRelationResolution =
	| {
		kind: "print_source";
		relationKey: string;
		currentAsset: ReturnType<typeof toEditorSafePrivatePrintSourceAsset>;
	}
	| {
		kind: "paid_digital_file";
		relationKey: string;
		currentAsset: ReturnType<typeof toEditorSafePaidDigitalFileAsset>;
	};

/**
 * Resolve one proven active-graph relation without trusting browser-supplied
 * product or tenant metadata. A null result means only that the requested key
 * did not resolve exactly once; callers retain their own conflict ordering.
 */
function resolveCatalogGraphV2PrivateAssetRelation(
	active: LoadedCatalogProductGraphV2,
	relation: CatalogGraphV2PrivateAssetRelation,
): CatalogPrivateAssetRelationResolution | null {
	if (relation.kind === "print_source") {
		if (active.draft.productKind !== "print" && active.draft.productKind !== "print_set") {
			throw new Error("Catalog print-source relations require a print-family product");
		}
		const matches = active.printSourceAssets.filter(
			(source) => source.relationKey === relation.relationKey,
		);
		if (matches.length !== 1 || !matches[0]) return null;
		return {
			kind: relation.kind,
			relationKey: relation.relationKey,
			currentAsset: toEditorSafePrivatePrintSourceAsset(matches[0].asset),
		};
	}

	if (active.draft.productKind !== "digital_download") {
		throw new Error("Catalog paid-file relations require a digital-download product");
	}
	if (!active.paidFileAsset || active.paidFileAsset.relationKey !== relation.relationKey) {
		return null;
	}
	return {
		kind: relation.kind,
		relationKey: relation.relationKey,
		currentAsset: toEditorSafePaidDigitalFileAsset(active.paidFileAsset.asset),
	};
}

function catalogPrivateAssetRelationResolutionError(
	relation: CatalogGraphV2PrivateAssetRelation,
) {
	return relation.kind === "print_source"
		? new Error("Catalog print-source relation key must resolve exactly once")
		: new Error("Catalog paid-file relation key must resolve exactly once");
}

async function requireOwnedCatalogGraphV2RevisionForDiscardReplay(
	ctx: MutationCtx,
	product: CatalogGraphV2Product,
	revisionId: Id<"catalogProductRevisions">,
) {
	const revision = await ctx.db.get(revisionId);
	if (!revision) throw new Error("Catalog V2 revision not found");
	if (
		revision.schemaVersion !== 2
		|| revision.siteUrl !== product.siteUrl
		|| revision.productId !== product._id
		|| revision.productKind !== product.productKind
	) {
		throw new Error("Catalog V2 revision ownership mismatch");
	}
	if (
		revision.createdAt < product.createdAt
		|| revision.createdAt > product.updatedAt
	) {
		throw new Error("Catalog revision timestamp is outside its product lifecycle");
	}

	// An unpublished product clears its identity slug when its final draft is
	// discarded. Reconstruct that historical slug only for the integrity read;
	// no document is written during an idempotent discard replay.
	const validationProduct =
		product.slug === undefined && product.publishedRevisionId === undefined
			? { ...product, slug: revision.slug }
			: product;
	await loadCatalogProductGraphV2Revision(ctx, validationProduct, revisionId);
}

/** Create one dormant, private V2 product identity and its first draft graph. */
export async function createCatalogProductGraphV2Draft(
	ctx: MutationCtx,
	args: {
		siteUrl: string;
		productKey: string;
		draft: CatalogProductGraphV2Draft;
	},
) {
	const { identity, client } = await requireSiteAdmin(ctx, args.siteUrl, "editor");
	validateCatalogProductKey(args.productKey);
	validateCatalogProductGraphV2Draft(args.draft);
	const draft = await normalizeCatalogProductGraphV2DraftAssets(
		ctx,
		client.siteUrl,
		args.draft,
	);
	requireCatalogProductKindEnabled(client, draft.productKind);
	const checksum = await checksumCatalogProductGraphV2Draft(draft);
	const existing = await getProductByKey(ctx, client.siteUrl, args.productKey);
	if (existing) {
		const product = requireCatalogProductGraphV2Product(existing);
		if (product.productKind !== draft.productKind) {
			throw new Error(`Catalog product key "${args.productKey}" already exists`);
		}
		const [active, published] = await Promise.all([
			loadCatalogProductGraphV2Revision(ctx, product, product.draftRevisionId),
			loadCatalogProductGraphV2RevisionSummary(
				ctx,
				product,
				product.publishedRevisionId,
			),
		]);
		assertCatalogGraphV2ProductLifecycle(product, active?.revision ?? null, published);
		if (active?.revision.checksum === checksum) {
			return { productId: product._id, revisionId: active.revision._id };
		}
		throw new Error(`Catalog product key "${args.productKey}" already exists`);
	}

	const slug = canonicalCatalogSlug(draft.slug);
	await requireAvailableSlug(ctx, client.siteUrl, slug);
	const products = await ctx.db
		.query("catalogProducts")
		.withIndex("by_siteUrl_and_graphVersion_and_productKind_and_createdAt", (query) =>
			query
				.eq("siteUrl", client.siteUrl)
				.eq("graphVersion", 2)
				.eq("productKind", draft.productKind),
		)
		.take(CATALOG_PRODUCT_LIMITS.productsPerKind + 1);
	if (products.length >= CATALOG_PRODUCT_LIMITS.productsPerKind) {
		throw new Error(
			`A site cannot exceed ${CATALOG_PRODUCT_LIMITS.productsPerKind} ${draft.productKind} products`,
		);
	}

	const now = Date.now();
	validateCatalogTimestamp(now, "Catalog product created timestamp");
	const actor = identity.tokenIdentifier;
	const productId = await ctx.db.insert("catalogProducts", {
		siteUrl: client.siteUrl,
		productKey: args.productKey,
		productKind: draft.productKind,
		graphVersion: 2,
		slug,
		createdAt: now,
		createdBy: actor,
		updatedAt: now,
		updatedBy: actor,
	});
	const productValue = await ctx.db.get(productId);
	if (!productValue) throw new Error("Catalog product creation failed");
	const product = requireCatalogProductGraphV2Product(productValue);
	const inserted = await insertCatalogProductGraphV2Revision(ctx, {
		product,
		draft,
		source: "admin",
		createdAt: now,
		createdBy: actor,
	});
	if (inserted.checksum !== checksum) {
		throw new Error("Catalog V2 normalized checksum changed during insertion");
	}
	await ctx.db.patch(product._id, { draftRevisionId: inserted.revisionId });
	return { productId: product._id, revisionId: inserted.revisionId };
}

/** Save a replacement V2 draft while retaining every historical graph. */
export async function saveCatalogProductGraphV2Draft(
	ctx: MutationCtx,
	args: {
		productId: Id<"catalogProducts">;
		expectedDraftRevisionId?: Id<"catalogProductRevisions">;
		draft: CatalogProductGraphV2Draft;
	},
) {
	const { doc, client } = await requireDocumentSiteAdminWithClient(
		ctx,
		"catalogProducts",
		args.productId, "editor",
	);
	const product = requireCatalogProductGraphV2Product(doc);
	requireCatalogProductKindEnabled(client, product.productKind);
	validateCatalogProductGraphV2Draft(args.draft);
	if (product.productKind !== args.draft.productKind) {
		throw new Error("Catalog V2 draft product kind does not match its product");
	}
	const draft = await normalizeCatalogProductGraphV2DraftAssets(
		ctx,
		product.siteUrl,
		args.draft,
	);
	const checksum = await checksumCatalogProductGraphV2Draft(draft);
	const [active, published] = await Promise.all([
		loadCatalogProductGraphV2Revision(ctx, product, product.draftRevisionId),
		loadCatalogProductGraphV2RevisionSummary(
			ctx,
			product,
			product.publishedRevisionId,
		),
	]);
	assertCatalogGraphV2ProductLifecycle(product, active?.revision ?? null, published);
	if (active?.revision.checksum === checksum) {
		return { productId: product._id, revisionId: active.revision._id };
	}
	assertExpectedCatalogGraphV2Draft(product, args.expectedDraftRevisionId);

	const slug = canonicalCatalogSlug(draft.slug);
	if (product.publishedRevisionId && product.slug !== slug) {
		throw new Error("Published product slug changes require redirect support");
	}
	await requireAvailableSlug(ctx, product.siteUrl, slug, product._id);
	const identity = await requireAuth(ctx);
	const now = Date.now();
	validateCatalogTimestamp(now, "Catalog product updated timestamp");
	if (now < product.updatedAt) {
		throw new Error("Catalog product updated timestamp cannot move backwards");
	}
	const inserted = await insertCatalogProductGraphV2Revision(ctx, {
		product,
		draft,
		source: "admin",
		createdAt: now,
		createdBy: identity.tokenIdentifier,
	});
	if (inserted.checksum !== checksum) {
		throw new Error("Catalog V2 normalized checksum changed during insertion");
	}
	await ctx.db.patch(product._id, {
		slug,
		draftRevisionId: inserted.revisionId,
		updatedAt: now,
		updatedBy: identity.tokenIdentifier,
	});
	return { productId: product._id, revisionId: inserted.revisionId };
}

/** List bounded, safe candidate assets for one proven active draft relation. */
export async function listCatalogProductGraphV2DraftPrivateAssetCandidates(
	ctx: QueryCtx,
	args: {
		productId: Id<"catalogProducts">;
		expectedDraftRevisionId: Id<"catalogProductRevisions">;
		relation: CatalogGraphV2PrivateAssetRelation;
		paginationOpts: PaginationOptions;
	},
) {
	const { doc, client } = await requireDocumentSiteAdminWithClient(
		ctx,
		"catalogProducts",
		args.productId, "editor",
	);
	const product = requireCatalogProductGraphV2Product(doc);
	requireCatalogProductKindEnabled(client, product.productKind);
	if (!product.draftRevisionId) {
		throw new Error("Catalog private-asset candidates require an active draft");
	}
	assertExpectedCatalogGraphV2Draft(product, args.expectedDraftRevisionId);
	const active = await loadCatalogProductGraphV2Revision(
		ctx,
		product,
		product.draftRevisionId,
	);
	if (!active) {
		throw new Error("Catalog private-asset candidates require an active draft");
	}
	const relation = resolveCatalogGraphV2PrivateAssetRelation(active, args.relation);
	if (!relation) throw catalogPrivateAssetRelationResolutionError(args.relation);
	const candidates = await listCatalogPrivateAssetCandidates(
		ctx,
		product.siteUrl,
		args.relation,
		args.paginationOpts,
	);
	return {
		productId: product._id,
		draftRevisionId: product.draftRevisionId,
		relation,
		...candidates,
	};
}

/** Replace one existing private relation without accepting a whole draft from the client. */
export async function replaceCatalogProductGraphV2DraftPrivateAsset(
	ctx: MutationCtx,
	args: {
		productId: Id<"catalogProducts">;
		expectedDraftRevisionId: Id<"catalogProductRevisions">;
		relation: CatalogGraphV2PrivateAssetReplacement;
	},
) {
	const { doc, client } = await requireDocumentSiteAdminWithClient(
		ctx,
		"catalogProducts",
		args.productId, "editor",
	);
	const product = requireCatalogProductGraphV2Product(doc);
	requireCatalogProductKindEnabled(client, product.productKind);
	const active = await loadCatalogProductGraphV2Revision(
		ctx,
		product,
		product.draftRevisionId,
	);
	if (!active) throw new Error("Catalog private-asset replacement requires an active draft");
	const relation = resolveCatalogGraphV2PrivateAssetRelation(active, args.relation);
	if (!relation) {
		assertExpectedCatalogGraphV2Draft(product, args.expectedDraftRevisionId);
		throw catalogPrivateAssetRelationResolutionError(args.relation);
	}

	let draft: CatalogProductGraphV2Draft;
	if (args.relation.kind === "print_source") {
		if (active.draft.productKind !== "print" && active.draft.productKind !== "print_set") {
			throw new Error("Catalog print-source relations require a print-family product");
		}
		const target = await requireVerifiedPrintSourceAsset(
			ctx,
			product.siteUrl,
			args.relation.assetId,
		);
		draft = {
			...active.draft,
			printSources: active.draft.printSources.map((source) =>
				source.key === args.relation.relationKey
					? { ...source, assetId: target._id }
					: source
			),
		};
	} else {
		if (active.draft.productKind !== "digital_download") {
			throw new Error("Catalog paid-file relations require a digital-download product");
		}
		const target = await requireVerifiedPaidFileAssetById(
			ctx,
			product.siteUrl,
			args.relation.assetId,
		);
		draft = {
			...active.draft,
			paidFile: {
				key: relation.relationKey,
				assetId: target._id,
				...(target.version === undefined
					? {}
					: { version: target.version }),
			},
		};
	}

	return await saveCatalogProductGraphV2Draft(ctx, {
		productId: product._id,
		expectedDraftRevisionId: args.expectedDraftRevisionId,
		draft,
	});
}

/** Clear only the active pointer; immutable V2 product history is retained. */
export async function discardCatalogProductGraphV2Draft(
	ctx: MutationCtx,
	args: {
		productId: Id<"catalogProducts">;
		draftRevisionId: Id<"catalogProductRevisions">;
	},
) {
	const { doc, client } = await requireDocumentSiteAdminWithClient(
		ctx,
		"catalogProducts",
		args.productId, "editor",
	);
	const product = requireCatalogProductGraphV2Product(doc);
	requireCatalogProductKindEnabled(client, product.productKind);
	await loadCatalogGraphV2RevisionSummaries(ctx, product);
	if (product.draftRevisionId === args.draftRevisionId) {
		await loadCatalogProductGraphV2Revision(ctx, product, args.draftRevisionId);
		const identity = await requireAuth(ctx);
		const now = Date.now();
		validateCatalogTimestamp(now, "Catalog product updated timestamp");
		if (now < product.updatedAt) {
			throw new Error("Catalog product updated timestamp cannot move backwards");
		}
		await ctx.db.patch(product._id, {
			draftRevisionId: undefined,
			...(product.publishedRevisionId ? {} : { slug: undefined }),
			updatedAt: now,
			updatedBy: identity.tokenIdentifier,
		});
		return { productId: product._id, draftRevisionId: null };
	}
	if (!product.draftRevisionId) {
		await requireOwnedCatalogGraphV2RevisionForDiscardReplay(
			ctx,
			product,
			args.draftRevisionId,
		);
		return { productId: product._id, draftRevisionId: null };
	}
	throw new Error("Catalog draft conflict: reload before discarding");
}

type CatalogPublicationCas = {
	productId: Id<"catalogProducts">;
	expectedDraftRevisionId: Id<"catalogProductRevisions"> | null;
	expectedPublishedRevisionId: Id<"catalogProductRevisions"> | null;
	expectedUpdatedAt: number;
};

const CATALOG_PUBLIC_PRODUCT_CAP = 100;
// Client sites still read `listPublished`, which loads every photo and private file of
// every product in one query. Convex stops a query at 4,096 index ranges. Any 40 products
// fit; past that, publishing adds up what the shop would need.
const CATALOG_PUBLIC_UNCOUNTED_PRODUCTS = 40;
const CATALOG_PUBLIC_RANGE_BUDGET = 3_500;
const CATALOG_PUBLICATION_CONFLICT = "Catalog publication conflict: reload before retrying";
const CATALOG_PUBLIC_UNAVAILABLE = "Catalog public reads are unavailable";

function publicationConflict(): never {
	throw new Error(CATALOG_PUBLICATION_CONFLICT);
}

function validatePublicationCas(args: CatalogPublicationCas) {
	if (!Number.isSafeInteger(args.expectedUpdatedAt) || args.expectedUpdatedAt < 0) {
		publicationConflict();
	}
}

function hasExactPublicationCas(product: CatalogGraphV2Product, args: CatalogPublicationCas) {
	return product.draftRevisionId === (args.expectedDraftRevisionId ?? undefined)
		&& product.publishedRevisionId === (args.expectedPublishedRevisionId ?? undefined)
		&& product.updatedAt === args.expectedUpdatedAt;
}

function nextPublicationTimestamp(product: CatalogGraphV2Product) {
	const timestamp = Math.max(Date.now(), product.updatedAt + 1);
	try {
		validateCatalogTimestamp(timestamp, "Catalog publication timestamp");
	} catch {
		publicationConflict();
	}
	if (timestamp <= product.updatedAt) publicationConflict();
	return timestamp;
}

function assertCatalogPublicationHeader(product: CatalogGraphV2Product) {
	validateCatalogProductKey(product.productKey);
	validateCatalogProductSlug(product.slug);
	validateCatalogTimestamp(product.createdAt, "Catalog product created timestamp");
	validateCatalogTimestamp(product.updatedAt, "Catalog product updated timestamp");
	if (product.updatedAt < product.createdAt) {
		throw new Error("Catalog product updated timestamp cannot precede created timestamp");
	}
	const published = product.publishedRevisionId !== undefined;
	if (
		published !== (product.publishedAt !== undefined)
		|| published !== (product.publishedBy !== undefined)
	) throw new Error("Catalog product publication fields must move together");
}

async function requireCatalogPublicationSiteAdmin(
	ctx: MutationCtx,
	productId: Id<"catalogProducts">,
) {
	const authorized = await requireDocumentSiteAdminWithClient(
		ctx,
		"catalogProducts",
		productId, "editor",
	);
	const product = requireCatalogProductGraphV2Product(authorized.doc);
	return {
		product,
		client: authorized.client,
		actor: authorized.identity.tokenIdentifier,
	};
}

async function loadPublishedCatalogProductHeaders(
	ctx: CatalogContext,
	siteUrl: string,
) {
	return await ctx.db
		.query("catalogProducts")
		.withIndex(
			"by_siteUrl_and_graphVersion_and_publishedAt",
			(query) => query
				.eq("siteUrl", siteUrl)
				.eq("graphVersion", 2)
				.gte("publishedAt", 0),
		)
		.take(CATALOG_PUBLIC_PRODUCT_CAP + 1);
}

/** Index ranges `listPublished` reads for one product, including a newer draft. */
function publicListRanges(revision: Doc<"catalogProductRevisions"> | null) {
	if (revision?.schemaVersion !== 2) return 0;
	return 15
		+ revision.webMediaCount
		+ 2 * (revision.printSourceCount + revision.digitalFileCount);
}

async function requireCatalogPublicationCapacity(
	ctx: MutationCtx,
	product: CatalogGraphV2Product,
	revision: Doc<"catalogProductRevisions">,
) {
	const published = await loadPublishedCatalogProductHeaders(ctx, product.siteUrl);
	// Republishing replaces this product's own place in the shop.
	const others = published.filter(({ _id }) => _id !== product._id);
	if (others.length >= CATALOG_PUBLIC_PRODUCT_CAP) {
		throw new Error("Catalog public product limit exceeded");
	}
	if (others.length < CATALOG_PUBLIC_UNCOUNTED_PRODUCTS) return;
	const revisions = await mapCatalogGraphListInBatches(others, async ({ publishedRevisionId }) =>
		publishedRevisionId ? await ctx.db.get(publishedRevisionId) : null
	);
	const ranges = [revision, ...revisions]
		.reduce((total, value) => total + publicListRanges(value), 0);
	if (ranges > CATALOG_PUBLIC_RANGE_BUDGET) {
		throw new Error("Catalog public product limit exceeded");
	}
}

async function projectPublishedCatalogProduct(
	ctx: QueryCtx | MutationCtx,
	product: CatalogGraphV2Product,
) {
	await proveTenantWideCatalogIdentity(ctx, product);
	const [draft, published] = await Promise.all([
		loadCatalogProductGraphV2RevisionSummary(ctx, product, product.draftRevisionId),
		loadCatalogProductGraphV2Revision(ctx, product, product.publishedRevisionId),
	]);
	assertCatalogGraphV2ProductLifecycle(
		product,
		draft,
		published?.revision ?? null,
	);
	if (!published) throw new Error("Catalog published revision not found");
	return projectCatalogProductGraphV2Public(published);
}

export async function publishCatalogProductGraphV2Draft(
	ctx: MutationCtx,
	args: CatalogPublicationCas,
) {
	const { product, client, actor } = await requireCatalogPublicationSiteAdmin(
		ctx,
		args.productId,
	);
	requireCatalogProductKindEnabled(client, product.productKind);
	validatePublicationCas(args);
	if (!args.expectedDraftRevisionId || !hasExactPublicationCas(product, args)) {
		publicationConflict();
	}
	const [draft, priorPublished] = await Promise.all([
		loadCatalogProductGraphV2Revision(ctx, product, args.expectedDraftRevisionId),
		loadCatalogProductGraphV2RevisionSummary(
			ctx,
			product,
			args.expectedPublishedRevisionId ?? undefined,
		),
	]);
	assertCatalogGraphV2ProductLifecycle(product, draft?.revision ?? null, priorPublished);
	if (!draft) publicationConflict();
	projectCatalogProductGraphV2Public(draft);
	await proveTenantWideCatalogIdentity(ctx, product);
	await requireCatalogPublicationCapacity(ctx, product, draft.revision);
	const timestamp = nextPublicationTimestamp(product);
	await ctx.db.patch(product._id, {
		publishedRevisionId: draft.revision._id,
		publishedAt: timestamp,
		publishedBy: actor,
		updatedAt: timestamp,
		updatedBy: actor,
	});
	return {
		productId: product._id,
		draftRevisionId: draft.revision._id,
		publishedRevisionId: draft.revision._id,
		updatedAt: timestamp,
		publishedAt: timestamp,
	};
}

export async function unpublishCatalogProductGraphV2(
	ctx: MutationCtx,
	args: CatalogPublicationCas,
) {
	const { product, actor } = await requireCatalogPublicationSiteAdmin(
		ctx,
		args.productId,
	);
	validatePublicationCas(args);
	if (!args.expectedPublishedRevisionId || !hasExactPublicationCas(product, args)) {
		publicationConflict();
	}
	await loadCatalogGraphV2RevisionSummaries(ctx, product);
	const timestamp = nextPublicationTimestamp(product);
	await ctx.db.patch(product._id, {
		publishedRevisionId: undefined,
		publishedAt: undefined,
		publishedBy: undefined,
		updatedAt: timestamp,
		updatedBy: actor,
	});
	return {
		productId: product._id,
		draftRevisionId: args.expectedDraftRevisionId,
		publishedRevisionId: null,
		updatedAt: timestamp,
		publishedAt: null,
	};
}

async function loadPublicCatalogProductKinds(ctx: QueryCtx, siteUrl: string) {
	try {
		return await loadCatalogProductKinds(ctx, siteUrl);
	} catch {
		throw new Error(CATALOG_PUBLIC_UNAVAILABLE);
	}
}

function ordinalCompare(left: string, right: string) {
	return left < right ? -1 : left > right ? 1 : 0;
}

type CatalogShopOrder = { featured: boolean; orderRank: string | null; slug: string };

function compareShopOrder(left: CatalogShopOrder, right: CatalogShopOrder) {
	if (left.featured !== right.featured) return left.featured ? -1 : 1;
	const leftRank = left.orderRank;
	const rightRank = right.orderRank;
	if ((leftRank === null) !== (rightRank === null)) return leftRank === null ? 1 : -1;
	const rankOrder = leftRank !== null && rightRank !== null
		? ordinalCompare(leftRank, rightRank)
		: 0;
	return rankOrder || ordinalCompare(left.slug, right.slug);
}

/** Published products of the kinds this site may sell, before any graph read. */
async function loadPublicCatalogProducts(ctx: QueryCtx, siteUrl: string) {
	if (await isPublicSiteOffline(ctx, siteUrl)) return [];
	const enabledKinds = await loadPublicCatalogProductKinds(ctx, siteUrl);
	const rows = await loadPublishedCatalogProductHeaders(ctx, siteUrl);
	if (rows.length > CATALOG_PUBLIC_PRODUCT_CAP) {
		throw new Error("Catalog public product limit exceeded");
	}
	const enabledKindSet = new Set(enabledKinds);
	return rows
		.filter((value) => enabledKindSet.has(value.productKind))
		.map((value) => {
			const product = requireCatalogProductGraphV2Product(value);
			assertCatalogPublicationHeader(product);
			return product;
		});
}

export async function listPublishedCatalogProductGraphsV2(
	ctx: QueryCtx,
	siteUrl: string,
) {
	const projected = await mapCatalogGraphListInBatches(
		await loadPublicCatalogProducts(ctx, siteUrl),
		async (product) => await projectPublishedCatalogProduct(ctx, product),
		CATALOG_PUBLIC_PROJECTION_BATCH,
	);
	return projected.sort((left, right) =>
		compareShopOrder(
			{ ...left.shopPlacement, slug: left.slug },
			{ ...right.shopPlacement, slug: right.slug },
		)
		|| ordinalCompare(left.productId, right.productId)
	);
}

async function projectCatalogShopCard(ctx: QueryCtx, product: CatalogGraphV2Product) {
	await proveTenantWideCatalogIdentity(ctx, product);
	const [draft, published] = await Promise.all([
		loadCatalogProductGraphV2RevisionSummary(ctx, product, product.draftRevisionId),
		loadCatalogProductGraphV2ShopCard(ctx, product, product.publishedRevisionId),
	]);
	assertCatalogGraphV2ProductLifecycle(product, draft, published?.revision ?? null);
	if (!published) throw new Error("Catalog published revision not found");
	return published.card;
}

/** Cards for the products on sale now, in the same order as the full public list. */
export async function listCatalogShopCards(ctx: QueryCtx, siteUrl: string) {
	const cards = await mapCatalogGraphListInBatches(
		await loadPublicCatalogProducts(ctx, siteUrl),
		async (product) => await projectCatalogShopCard(ctx, product),
	);
	return cards
		.filter((card): card is CatalogShopCard => card !== null)
		.sort(compareShopOrder);
}

export async function getPublishedCatalogProductGraphV2BySlug(
	ctx: QueryCtx,
	args: { siteUrl: string; slug: string },
) {
	if (await isPublicSiteOffline(ctx, args.siteUrl)) return null;
	const enabledKinds = await loadPublicCatalogProductKinds(ctx, args.siteUrl);
	const value = await ctx.db
		.query("catalogProducts")
		.withIndex("by_siteUrl_and_slug", (query) =>
			query.eq("siteUrl", args.siteUrl).eq("slug", args.slug)
		)
		.unique();
	if (
		!value
		|| value.graphVersion !== 2
		|| !enabledKinds.includes(value.productKind)
	) return null;
	const product = requireCatalogProductGraphV2Product(value);
	assertCatalogPublicationHeader(product);
	if (!product.publishedRevisionId) return null;
	return await projectPublishedCatalogProduct(ctx, product);
}

/**
 * Authenticated Editor-only detail read with no storage keys or capabilities.
 * Disabled kinds remain readable so their published pointers can be removed.
 */
export async function getCatalogProductGraphV2EditorState(
	ctx: QueryCtx,
	productId: Id<"catalogProducts">,
) {
	const { doc } = await requireDocumentSiteAdminWithClient(
		ctx,
		"catalogProducts",
		productId, "editor",
	);
	const product = requireCatalogProductGraphV2Product(doc);
	const [draft, published] = await Promise.all([
		loadCatalogProductGraphV2Revision(ctx, product, product.draftRevisionId),
		loadCatalogProductGraphV2Revision(ctx, product, product.publishedRevisionId),
	]);
	assertCatalogGraphV2ProductLifecycle(
		product,
		draft?.revision ?? null,
		published?.revision ?? null,
	);
	return {
		productId: product._id,
		productKey: product.productKey,
		productKind: product.productKind,
		graphVersion: 2 as const,
		slug: product.slug ?? null,
		draft: projectCatalogProductGraphV2ForEditor(draft),
		published: projectCatalogProductGraphV2ForEditor(published),
		createdAt: product.createdAt,
		updatedAt: product.updatedAt,
		publishedAt: product.publishedAt ?? null,
	};
}

/**
 * Bounded V2 headers for one authenticated tenant and product kind.
 * Disabled kinds remain discoverable for publication cleanup, but all writers
 * other than unpublish continue to enforce the current capability policy.
 */
export async function listCatalogProductGraphsV2ForEditor(
	ctx: QueryCtx,
	siteUrl: string,
	productKind: CatalogProductKind,
) {
	const { client } = await requireSiteAdmin(ctx, siteUrl, "editor");
	const products = await ctx.db
		.query("catalogProducts")
		.withIndex("by_siteUrl_and_graphVersion_and_productKind_and_createdAt", (query) =>
			query
				.eq("siteUrl", client.siteUrl)
				.eq("graphVersion", 2)
				.eq("productKind", productKind),
		)
		.order("desc")
		.take(CATALOG_PRODUCT_LIMITS.productsPerKind + 1);
	if (products.length > CATALOG_PRODUCT_LIMITS.productsPerKind) {
		throw new Error(`Catalog ${productKind} product limit exceeded`);
	}

	const productKeys = new Set<string>();
	const slugs = new Set<string>();
	const validatedProducts = products.map((value) => {
		const product = requireCatalogProductGraphV2Product(value);
		if (product.productKind !== productKind) {
			throw new Error("Catalog V2 product kind index mismatch");
		}
		if (productKeys.has(product.productKey)) {
			throw new Error("Duplicate catalog product key");
		}
		productKeys.add(product.productKey);
		if (product.slug !== undefined) {
			if (slugs.has(product.slug)) {
				throw new Error("Duplicate catalog product slug");
			}
			slugs.add(product.slug);
		}
		return product;
	});

	// Exact tenant-wide key and slug indexes are not unique constraints. Prove
	// ownership in bounded batches so cross-kind or V1/V2 corruption fails closed
	// without exceeding Convex's concurrent-I/O ceiling at the 500-row boundary.
	await mapCatalogGraphListInBatches(
		validatedProducts,
		async (product) => await proveTenantWideCatalogIdentity(ctx, product),
	);

	return await mapCatalogGraphListInBatches(validatedProducts, async (product) => {
		const { draft, published } = await loadCatalogGraphV2RevisionSummaries(
			ctx,
			product,
		);
		return {
			productId: product._id,
			productKey: product.productKey,
			productKind: product.productKind,
			graphVersion: 2 as const,
			slug: product.slug ?? null,
			draft,
			published,
			createdAt: product.createdAt,
			updatedAt: product.updatedAt,
			publishedAt: product.publishedAt ?? null,
		};
	});
}
