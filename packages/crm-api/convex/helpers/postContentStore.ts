import type { WithoutSystemFields } from "convex/server";
import { compareValues } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { requireDocumentSiteAdmin, requireSiteAdmin } from "../authHelpers";
import {
	assertExpectedPostDraft,
	asPostRevisionPayload,
	assertPostDocument,
	assertPostRevisionOwnership,
	canUpdateDraftInPlace,
	contentRevisionId,
	getPostRevision,
	listPostDocuments,
	loadPostRevision,
	loadPostRows,
	preparePostDraftRevision,
	requirePostDraftRelations,
	validatePostDocumentKey,
} from "./postContentGraph";
import {
	POST_CONTENT_LIMITS,
	requireCanonicalPostSlug,
	toPublishedPostDraft,
	toPublishedPostHeader,
	type PostDraft,
} from "./postContentValidators";
import {
	requireContentSlugAvailable,
	requirePublishedSlugChangeIntent,
	requireValidPublishedSlugChangeRetry,
	retainPreviousPublishedSlug,
} from "./contentSlugHistory";
import { contentRevisionProvenanceFields } from "./contentRevisionProvenance";
import {
	archiveContentDocument,
	requireActiveContentDocument,
	restoreContentDocument,
	unpublishContentDocument,
} from "./contentLifecycle";
import type { PublishedSlugChange } from "./contentValidators";

type PostDraftWriterBase = {
	actor: string;
	now: number;
};

export type PostDraftWriter = PostDraftWriterBase & (
	| { source: "admin" | "sanityImport" }
	| {
		source: "restore";
		restoredFromRevisionId: Id<"contentRevisions">;
		restoreOperationId: string;
		restoreRequestDigest: string;
	}
);

function canonicalDraftSlug(draft: PostDraft) {
	if (draft.slug === undefined || !draft.slug.trim()) return undefined;
	try {
		return requireCanonicalPostSlug(draft.slug);
	} catch {
		return undefined;
	}
}

async function getDocumentByKey(
	ctx: MutationCtx,
	siteUrl: string,
	documentKey: string,
) {
	return await ctx.db
		.query("contentDocuments")
		.withIndex("by_siteUrl_and_kind_and_documentKey", (q) =>
			q
				.eq("siteUrl", siteUrl)
				.eq("kind", "post")
				.eq("documentKey", documentKey),
		)
		.unique();
}

/** Every row a revision stores beside its header, each list in display order. */
function postRevisionRows(
	document: Doc<"contentDocuments">,
	revisionId: Id<"contentRevisions">,
	draft: PostDraft,
) {
	const { siteUrl, _id: documentId } = document;
	const owner = { siteUrl, documentId, revisionId };
	const reference = { siteUrl, fromDocumentId: documentId, fromRevisionId: revisionId };
	const bodyImages = draft.body.blocks.filter((block) => block.type === "image");
	const technicalItems = (field: "equipment" | "material", items: PostDraft["equipment"]) =>
		items.map((item, order) => ({
			...owner,
			field,
			itemKey: item.key,
			order,
			label: item.label,
			details: item.details,
		}));
	return {
		blocks: draft.body.blocks.map((block, order) => ({
			...owner,
			blockKey: block.key,
			order,
			block: block.type === "image"
				? { type: "image" as const, key: block.key, placementKey: block.key }
				: block,
		})),
		media: [
			...bodyImages.map((image, order) => ({
				...owner,
				assetId: image.assetId as Id<"mediaAssets">,
				placementKey: image.key,
				role: "body" as const,
				order,
				altText: image.altText,
				caption: image.caption,
			})),
			...(draft.mainImage
				? [{
					...owner,
					assetId: draft.mainImage.assetId,
					placementKey: draft.mainImage.key,
					role: "main" as const,
					order: 0,
					altText: draft.mainImage.altText,
					caption: draft.mainImage.caption,
				}]
				: []),
		],
		references: [
			...(draft.authorDocumentId
				? [{
					...reference,
					toDocumentId: draft.authorDocumentId,
					field: "author" as const,
					referenceKey: "author",
					order: 0,
				}]
				: []),
			...draft.categories.map((category, order) => ({
				...reference,
				toDocumentId: category.documentId,
				field: "category" as const,
				referenceKey: category.key,
				order,
			})),
		],
		technicalItems: [
			...technicalItems("equipment", draft.equipment),
			...technicalItems("material", draft.materials),
		],
	};
}

/** Make the stored rows equal `next`, writing only the ones that differ. */
async function writeChangedRows<
	Table extends
		| "contentBlocks"
		| "contentMediaPlacements"
		| "contentReferences"
		| "contentPostTechnicalItems",
>(
	ctx: MutationCtx,
	table: Table,
	stored: Doc<Table>[],
	next: WithoutSystemFields<Doc<Table>>[],
	identity: (row: Doc<Table> | WithoutSystemFields<Doc<Table>>) => string,
) {
	const storedByIdentity = new Map(stored.map((row) => [identity(row), row]));
	const kept = new Set<Id<Table>>();
	for (const row of next) {
		const current = storedByIdentity.get(identity(row));
		if (!current) {
			await ctx.db.insert(table, row);
			continue;
		}
		kept.add(current._id);
		const fields = Object.keys(row) as (keyof typeof row)[];
		if (fields.some((field) => compareValues(row[field], current[field]) !== 0)) {
			await ctx.db.patch(table, current._id, row);
		}
	}
	for (const row of stored) if (!kept.has(row._id)) await ctx.db.delete(row._id);
}

/** Store one saved graph: as a new revision, or over `editableDraft` when it may change. */
async function storePostRevision(
	ctx: MutationCtx,
	document: Doc<"contentDocuments">,
	prepared: Awaited<ReturnType<typeof preparePostDraftRevision>>,
	writer: PostDraftWriter,
	editableDraft: Doc<"contentRevisions"> | null,
) {
	const { draft, checksum, payload } = prepared;
	const saved = { payload, checksum, createdAt: writer.now, createdBy: writer.actor };
	const revisionId = await ctx.db.insert("contentRevisions", {
		siteUrl: document.siteUrl,
		documentId: document._id,
		kind: "post",
		schemaVersion: 1,
		source: writer.source,
		...contentRevisionProvenanceFields(writer),
		...saved,
	});
	const storedRevisionId = editableDraft?._id ?? revisionId;
	await ctx.db.patch(storedRevisionId, editableDraft
		? { ...saved, latestSaveId: revisionId }
		: { latestSaveId: revisionId });
	// An in-place save needs only the new id, so other open editors see a conflict.
	if (editableDraft) await ctx.db.delete(revisionId);

	const stored = editableDraft ? await loadPostRows(ctx, editableDraft._id) : null;
	const next = postRevisionRows(document, storedRevisionId, draft);
	await writeChangedRows(
		ctx,
		"contentBlocks",
		stored?.blocks ?? [],
		next.blocks,
		(row) => row.blockKey,
	);
	await writeChangedRows(
		ctx,
		"contentMediaPlacements",
		stored ? [...stored.bodyMedia, ...stored.mainMedia] : [],
		next.media,
		(row) => `${row.role}:${row.placementKey}`,
	);
	await writeChangedRows(
		ctx,
		"contentReferences",
		stored ? [...stored.authorReferences, ...stored.categoryReferences] : [],
		next.references,
		(row) => `${row.field}:${row.referenceKey}`,
	);
	await writeChangedRows(
		ctx,
		"contentPostTechnicalItems",
		stored ? [...stored.equipmentRows, ...stored.materialRows] : [],
		next.technicalItems,
		(row) => `${row.field}:${row.itemKey}`,
	);
	return { revisionId, storedRevisionId };
}

async function requireExactCurrentRevision(
	ctx: MutationCtx,
	document: Doc<"contentDocuments">,
	revision: Doc<"contentRevisions"> | null,
	checksum: string,
	source?: PostDraftWriter["source"],
) {
	if (
		!revision ||
		revision.checksum !== checksum ||
		(source !== undefined && revision.source !== source)
	) {
		return null;
	}
	const loaded = await loadPostRevision(ctx, document, revision._id);
	if (!loaded) throw new Error("Post revision not found");
	return loaded;
}

async function requireCurrentPublishedPostSlug(
	ctx: MutationCtx,
	document: Doc<"contentDocuments">,
) {
	if (!document.publishedRevisionId) return;
	const revision = await ctx.db.get(document.publishedRevisionId);
	if (!revision) throw new Error("Published Post revision not found");
	assertPostRevisionOwnership(revision, document);
	const published = toPublishedPostHeader(asPostRevisionPayload(revision.payload));
	if (published.slug !== document.slug) throw new Error("Published Post slug mismatch");
}

export async function createPostDraftForSite(
	ctx: MutationCtx,
	args: {
		siteUrl: string;
		documentKey: string;
		draft: PostDraft;
		writer: PostDraftWriter;
	},
) {
	validatePostDocumentKey(args.documentKey);
	const prepared = await preparePostDraftRevision(ctx, args.draft);
	const { draft, checksum } = prepared;
	const existing = await getDocumentByKey(ctx, args.siteUrl, args.documentKey);
	if (existing) {
		const document = assertPostDocument(existing);
		const current = await requireExactCurrentRevision(
			ctx,
			document,
			await getPostRevision(ctx, document, document.draftRevisionId),
			checksum,
			args.writer.source,
		);
		if (current) {
			return {
				documentId: document._id,
				revisionId: contentRevisionId(current.revision),
				created: false,
			};
		}
		throw new Error("Post document key already exists");
	}
	const documents = await listPostDocuments(ctx, args.siteUrl);
	if (documents.length >= POST_CONTENT_LIMITS.documents) {
		throw new Error(
			`A site cannot exceed ${POST_CONTENT_LIMITS.documents} Post documents`,
		);
	}
	const slug = canonicalDraftSlug(draft);
	await requireContentSlugAvailable(ctx, {
		siteUrl: args.siteUrl,
		kind: "post",
		slug,
	});
	await requirePostDraftRelations(ctx, args.siteUrl, draft, false);

	const { actor, now } = args.writer;
	const documentId = await ctx.db.insert("contentDocuments", {
		siteUrl: args.siteUrl,
		kind: "post",
		documentKey: args.documentKey,
		slug,
		rank:
			documents.reduce(
				(maximum, document) => Math.max(maximum, document.rank),
				-1,
			) + 1,
		createdAt: now,
		createdBy: actor,
		updatedAt: now,
		updatedBy: actor,
	});
	const document = await ctx.db.get(documentId);
	if (!document) throw new Error("Post document creation failed");
	const { revisionId, storedRevisionId } = await storePostRevision(
		ctx,
		document,
		prepared,
		args.writer,
		null,
	);
	await ctx.db.patch(documentId, { draftRevisionId: storedRevisionId });
	return { documentId, revisionId, created: true };
}

export async function createPostDraft(
	ctx: MutationCtx,
	args: { siteUrl: string; documentKey: string; draft: PostDraft },
) {
	const { identity, client } = await requireSiteAdmin(ctx, args.siteUrl, "editor");
	const { documentId, revisionId } = await createPostDraftForSite(ctx, {
		siteUrl: client.siteUrl,
		documentKey: args.documentKey,
		draft: args.draft,
		writer: {
			actor: identity.tokenIdentifier,
			source: "admin",
			now: Date.now(),
		},
	});
	return { documentId, revisionId };
}

export async function savePostDraft(
	ctx: MutationCtx,
	args: {
		documentId: Id<"contentDocuments">;
		expectedDraftRevisionId?: Id<"contentRevisions">;
		draft: PostDraft;
	},
) {
	const stored = await requireDocumentSiteAdmin(
		ctx,
		"contentDocuments",
		args.documentId, "editor",
	);
	const document = assertPostDocument(stored);
	requireActiveContentDocument(document, "Post document");
	const prepared = await preparePostDraftRevision(ctx, args.draft);
	const { draft, checksum } = prepared;
	const currentDraft = await getPostRevision(ctx, document, document.draftRevisionId);
	const current = await requireExactCurrentRevision(ctx, document, currentDraft, checksum);
	if (current) {
		return { documentId: document._id, revisionId: contentRevisionId(current.revision) };
	}
	assertExpectedPostDraft(currentDraft, args.expectedDraftRevisionId);

	const slug = canonicalDraftSlug(draft);
	await requireContentSlugAvailable(ctx, {
		siteUrl: document.siteUrl,
		kind: "post",
		slug,
		documentId: document._id,
	});
	await requirePostDraftRelations(ctx, document.siteUrl, draft, false);
	const identity = await ctx.auth.getUserIdentity();
	if (!identity) throw new Error("Not authenticated");
	const now = Date.now();
	const { revisionId, storedRevisionId } = await storePostRevision(
		ctx,
		document,
		prepared,
		{
			actor: identity.tokenIdentifier,
			source: "admin",
			now,
		},
		currentDraft && canUpdateDraftInPlace(document, currentDraft) ? currentDraft : null,
	);
	await ctx.db.patch(document._id, {
		...(document.publishedRevisionId ? {} : { slug }),
		draftRevisionId: storedRevisionId,
		updatedAt: now,
		updatedBy: identity.tokenIdentifier,
	});
	return { documentId: document._id, revisionId };
}

export async function publishPostDraft(
	ctx: MutationCtx,
	args: {
		documentId: Id<"contentDocuments">;
		draftRevisionId: Id<"contentRevisions">;
		publishedSlugChange?: PublishedSlugChange;
	},
) {
	const stored = await requireDocumentSiteAdmin(
		ctx,
		"contentDocuments",
		args.documentId, "editor",
	);
	const document = assertPostDocument(stored);
	requireActiveContentDocument(document, "Post document");
	const currentDraft = await getPostRevision(ctx, document, document.draftRevisionId);
	const live = currentDraft
		? null
		: await getPostRevision(ctx, document, document.publishedRevisionId);
	if (live && contentRevisionId(live) === args.draftRevisionId) {
		const retry = await loadPostRevision(ctx, document, live._id);
		if (!retry) throw new Error("Published Post revision not found");
		const published = toPublishedPostDraft(retry.draft);
		if (published.slug !== document.slug) throw new Error("Published Post slug mismatch");
		await requireValidPublishedSlugChangeRetry(ctx, {
			document,
			kind: "post",
			intent: args.publishedSlugChange,
		});
		await requireContentSlugAvailable(ctx, {
			siteUrl: document.siteUrl,
			kind: "post",
			slug: published.slug,
			documentId: document._id,
		});
		await requirePostDraftRelations(ctx, document.siteUrl, published, true);
		return { documentId: document._id, revisionId: contentRevisionId(live) };
	}
	assertExpectedPostDraft(currentDraft, args.draftRevisionId);
	const loaded = await loadPostRevision(ctx, document, document.draftRevisionId);
	if (!loaded) throw new Error("Post draft revision not found");
	const published = toPublishedPostDraft(loaded.draft);
	await requireCurrentPublishedPostSlug(ctx, document);
	requirePublishedSlugChangeIntent({
		document,
		nextSlug: published.slug,
		intent: args.publishedSlugChange,
	});
	await requireContentSlugAvailable(ctx, {
		siteUrl: document.siteUrl,
		kind: "post",
		slug: published.slug,
		documentId: document._id,
	});
	await requirePostDraftRelations(ctx, document.siteUrl, published, true);
	const identity = await ctx.auth.getUserIdentity();
	if (!identity) throw new Error("Not authenticated");
	const now = Date.now();
	await retainPreviousPublishedSlug(ctx, {
		document,
		kind: "post",
		nextSlug: published.slug,
		actor: identity.tokenIdentifier,
		now,
	});
	await ctx.db.patch(document._id, {
		slug: published.slug,
		publishedRevisionId: loaded.revision._id,
		draftRevisionId: undefined,
		updatedAt: now,
		updatedBy: identity.tokenIdentifier,
		publishedAt: now,
		publishedBy: identity.tokenIdentifier,
	});
	return { documentId: document._id, revisionId: contentRevisionId(loaded.revision) };
}

export async function discardPostDraft(
	ctx: MutationCtx,
	args: { documentId: Id<"contentDocuments">; draftRevisionId: Id<"contentRevisions"> },
) {
	const stored = await requireDocumentSiteAdmin(
		ctx,
		"contentDocuments",
		args.documentId, "editor",
	);
	const document = assertPostDocument(stored);
	requireActiveContentDocument(document, "Post document");
	if (!document.draftRevisionId) {
		// Nothing is left to discard. The id of an in-place save has no row of its own.
		const discarded = await ctx.db.get(args.draftRevisionId);
		if (discarded) await loadPostRevision(ctx, document, discarded._id);
		return null;
	}
	assertExpectedPostDraft(
		await getPostRevision(ctx, document, document.draftRevisionId),
		args.draftRevisionId,
	);
	const identity = await ctx.auth.getUserIdentity();
	if (!identity) throw new Error("Not authenticated");
	await ctx.db.patch(document._id, {
		draftRevisionId: undefined,
		...(document.publishedRevisionId ? {} : { slug: undefined }),
		updatedAt: Date.now(),
		updatedBy: identity.tokenIdentifier,
	});
	return null;
}

export async function unpublishPostDocument(
	ctx: MutationCtx,
	documentId: Id<"contentDocuments">,
) {
	const stored = await requireDocumentSiteAdmin(
		ctx,
		"contentDocuments",
		documentId, "editor",
	);
	const document = assertPostDocument(stored);
	return await unpublishContentDocument(ctx, document, "Post document");
}

export async function archivePostDocument(
	ctx: MutationCtx,
	documentId: Id<"contentDocuments">,
) {
	const stored = await requireDocumentSiteAdmin(
		ctx,
		"contentDocuments",
		documentId, "editor",
	);
	const document = assertPostDocument(stored);
	return await archiveContentDocument(ctx, document);
}

export async function restorePostDocument(
	ctx: MutationCtx,
	documentId: Id<"contentDocuments">,
) {
	const stored = await requireDocumentSiteAdmin(
		ctx,
		"contentDocuments",
		documentId, "editor",
	);
	const document = assertPostDocument(stored);
	return await restoreContentDocument(ctx, document);
}
