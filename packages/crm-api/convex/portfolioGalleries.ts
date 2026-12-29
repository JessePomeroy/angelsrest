import { isPublicSiteOffline } from "./helpers/publicSiteAvailability";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, mutation, type MutationCtx, type QueryCtx, query } from "./_generated/server";
import { requireDocumentSiteAdmin, requireSiteAdmin } from "./authHelpers";
import {
	assertExpectedDraft,
	assertRevisionOwnership,
	canUpdateDraftInPlace,
	checksumPortfolioDraft,
	getPortfolioPlacements,
	getPortfolioRevision,
	loadEditorRevision,
	portfolioDraftFromRevision,
	portfolioRevisionId,
	requireReadyPortfolioAssets,
	requireReadyPortfolioSeoAsset,
	toEditorRevision,
	loadPublicPortfolioGallery,
} from "./helpers/portfolioData";
import {
	PORTFOLIO_GALLERY_MAX,
	PORTFOLIO_PUBLIC_PLACEMENT_MAX,
	portfolioGalleryDraftValidator,
	serializePortfolioGalleryDraft,
	toPublishedPortfolioGallery,
	validatePortfolioGalleryDraft,
} from "./helpers/portfolioValidators";

const REMOVE_BATCH_SIZE = 64;

function assertGalleryActive(gallery: Doc<"portfolioGalleries">) {
	if (gallery.deletionRequestedAt !== undefined) {
		throw new Error("Portfolio gallery is being deleted");
	}
}

async function requirePortfolioEditorUnlocked(ctx: MutationCtx, siteUrl: string) {
	const galleries = (await ctx.db
		.query("portfolioGalleries")
		.withIndex("by_siteUrl_and_portfolioOrder", (q) => q.eq("siteUrl", siteUrl))
		.take(PORTFOLIO_GALLERY_MAX + 1))
		.filter((gallery) => gallery.deletionRequestedAt === undefined);
	if (galleries.length > PORTFOLIO_GALLERY_MAX) {
		throw new Error("Portfolio gallery limit exceeded");
	}
}

function placementIdentity(key: string, assetId: Id<"mediaAssets">) {
	return `${key}:${assetId}`;
}

function placementContentChanged(
	stored: Doc<"portfolioPlacements">,
	next: Pick<Doc<"portfolioPlacements">, "order" | "altText" | "caption" | "focalPoint">,
) {
	return stored.order !== next.order
		|| stored.altText !== next.altText
		|| stored.caption !== next.caption
		|| stored.focalPoint?.x !== next.focalPoint?.x
		|| stored.focalPoint?.y !== next.focalPoint?.y;
}

export const saveDraft = mutation({
	args: {
		siteUrl: v.string(),
		galleryId: v.optional(v.id("portfolioGalleries")),
		expectedDraftRevisionId: v.optional(v.id("portfolioGalleryRevisions")),
		draft: portfolioGalleryDraftValidator,
	},
	handler: async (ctx, args) => {
		const { identity, client } = await requireSiteAdmin(ctx, args.siteUrl, "galleries");
		await requirePortfolioEditorUnlocked(ctx, client.siteUrl);
		validatePortfolioGalleryDraft(args.draft);
		const checksum = await checksumPortfolioDraft(serializePortfolioGalleryDraft(args.draft));
		const actor = identity.tokenIdentifier;
		const now = Date.now();
		let gallery: Doc<"portfolioGalleries"> | null = null;
		let retainedRevision: Doc<"portfolioGalleryRevisions"> | null = null;
		let editableDraft: Doc<"portfolioGalleryRevisions"> | null = null;
		let retainedPlacements = new Map<string, Doc<"portfolioPlacements">>();

		if (args.galleryId) {
			gallery = await ctx.db.get(args.galleryId);
			if (!gallery || gallery.siteUrl !== client.siteUrl) {
				throw new Error("Portfolio gallery not found");
			}
			assertGalleryActive(gallery);
			const currentDraft = await getPortfolioRevision(ctx, gallery.draftRevisionId);
			if (currentDraft) {
				assertRevisionOwnership(currentDraft, gallery);
				if (currentDraft.checksum === checksum) {
					return { galleryId: gallery._id, revisionId: portfolioRevisionId(currentDraft) };
				}
				if (canUpdateDraftInPlace(gallery, currentDraft)) editableDraft = currentDraft;
			}
			assertExpectedDraft(gallery, currentDraft, args.expectedDraftRevisionId);
			if (gallery.isPublished && gallery.slug !== args.draft.slug) {
				throw new Error("Published gallery slug changes require redirect support");
			}
			retainedRevision = currentDraft
				?? await getPortfolioRevision(ctx, gallery.publishedRevisionId);
			if (retainedRevision) {
				assertRevisionOwnership(retainedRevision, gallery);
				retainedPlacements = new Map(
					(await getPortfolioPlacements(ctx, retainedRevision._id)).map((placement) => [
						placementIdentity(placement.placementKey, placement.assetId),
						placement,
					]),
				);
			}
		} else if (args.expectedDraftRevisionId !== undefined) {
			throw new Error("Portfolio draft conflict: gallery does not exist");
		}

		const slugOwner = await ctx.db
			.query("portfolioGalleries")
			.withIndex("by_siteUrl_and_slug", (q) =>
				q.eq("siteUrl", client.siteUrl).eq("slug", args.draft.slug),
			)
			.unique();
		if (slugOwner && slugOwner._id !== gallery?._id) {
			throw new Error(`Portfolio gallery slug "${args.draft.slug}" already exists`);
		}
		const retiredSlug = await ctx.db
			.query("retiredPortfolioGalleryIdentities")
			.withIndex("by_siteUrl_and_slug", (q) =>
				q.eq("siteUrl", client.siteUrl).eq("slug", args.draft.slug),
			)
			.unique();
		if (retiredSlug && retiredSlug.galleryId !== gallery?._id) {
			throw new Error(`Portfolio gallery slug "${args.draft.slug}" is retired`);
		}
		// A photo already in an editable draft was checked when it was added, and
		// media deletion refuses photos that a draft uses.
		await requireReadyPortfolioAssets(
			ctx,
			client.siteUrl,
			editableDraft
				? args.draft.placements.filter((placement) =>
					!retainedPlacements.has(placementIdentity(placement.key, placement.assetId)))
				: args.draft.placements,
		);

		if (!gallery) {
			const siteGalleries = await ctx.db
				.query("portfolioGalleries")
				.withIndex("by_siteUrl_and_portfolioOrder", (q) => q.eq("siteUrl", client.siteUrl))
				.order("desc")
				.take(PORTFOLIO_GALLERY_MAX + 1);
			if (siteGalleries.length >= PORTFOLIO_GALLERY_MAX) {
				throw new Error(`A site cannot exceed ${PORTFOLIO_GALLERY_MAX} portfolio galleries`);
			}
			const galleryId = await ctx.db.insert("portfolioGalleries", {
				siteUrl: client.siteUrl,
				slug: args.draft.slug,
				portfolioOrder: (siteGalleries[0]?.portfolioOrder ?? -1) + 1,
				isPublished: false,
				isVisible: true,
				createdAt: now,
				createdBy: actor,
				updatedAt: now,
				updatedBy: actor,
			});
			gallery = await ctx.db.get(galleryId);
			if (!gallery) throw new Error("Portfolio gallery creation failed");
		}

		const saved = {
			title: args.draft.title,
			description: args.draft.description,
			slug: args.draft.slug,
			placementCount: args.draft.placements.length,
			checksum,
			createdAt: now,
			createdBy: actor,
		};
		const revisionId = await ctx.db.insert("portfolioGalleryRevisions", {
			siteUrl: client.siteUrl,
			galleryId: gallery._id,
			schemaVersion: 1,
			...saved,
			seoDescription: retainedRevision?.seoDescription,
			seoOgImageAssetId: retainedRevision?.seoOgImageAssetId,
			seoOgSourceAssetRef: retainedRevision?.seoOgSourceAssetRef,
			source: "admin",
		});
		const storedRevisionId = editableDraft?._id ?? revisionId;
		await ctx.db.patch(storedRevisionId, editableDraft
			? { ...saved, latestSaveId: revisionId }
			: { latestSaveId: revisionId });
		// An in-place save needs only the new id, so other open editors see a conflict.
		if (editableDraft) await ctx.db.delete(revisionId);
		await requireReadyPortfolioSeoAsset(
			ctx,
			client.siteUrl,
			retainedRevision?.seoOgImageAssetId,
		);
		const removedPlacements = new Map(editableDraft ? retainedPlacements : []);
		for (const [order, placement] of args.draft.placements.entries()) {
			const identity = placementIdentity(placement.key, placement.assetId);
			const retained = retainedPlacements.get(identity);
			const content = {
				order,
				altText: placement.altText,
				caption: placement.caption,
				focalPoint: placement.focalPoint,
			};
			if (editableDraft && retained) {
				removedPlacements.delete(identity);
				if (placementContentChanged(retained, content)) await ctx.db.patch(retained._id, content);
				continue;
			}
			await ctx.db.insert("portfolioPlacements", {
				siteUrl: client.siteUrl,
				galleryId: gallery._id,
				revisionId: storedRevisionId,
				assetId: placement.assetId,
				placementKey: placement.key,
				...content,
				sourceAssetRef: retained?.sourceAssetRef,
				sourceAltAbsent: retained?.sourceAltAbsent,
				sourceCropCanonical: retained?.sourceCropCanonical,
				sourceHotspotCanonical: retained?.sourceHotspotCanonical,
			});
		}
		for (const placement of removedPlacements.values()) await ctx.db.delete(placement._id);
		await ctx.db.patch(gallery._id, {
			slug: args.draft.slug,
			draftRevisionId: storedRevisionId,
			updatedAt: now,
			updatedBy: actor,
		});
		return { galleryId: gallery._id, revisionId };
	},
});

export const publish = mutation({
	args: {
		galleryId: v.id("portfolioGalleries"),
		draftRevisionId: v.id("portfolioGalleryRevisions"),
	},
	handler: async (ctx, args) => {
		const gallery = await requireDocumentSiteAdmin(ctx, "portfolioGalleries", args.galleryId, "galleries");
		assertGalleryActive(gallery);
		await requirePortfolioEditorUnlocked(ctx, gallery.siteUrl);
		const revision = await getPortfolioRevision(ctx, gallery.draftRevisionId);
		assertExpectedDraft(gallery, revision, args.draftRevisionId);
		if (!revision) throw new Error("Portfolio draft revision not found");
		assertRevisionOwnership(revision, gallery);
		const placements = await getPortfolioPlacements(ctx, revision._id);
		const draft = portfolioDraftFromRevision(revision, placements);
		toPublishedPortfolioGallery(draft);
		await requireReadyPortfolioAssets(ctx, gallery.siteUrl, draft.placements);
		await requireReadyPortfolioSeoAsset(ctx, gallery.siteUrl, revision.seoOgImageAssetId);
		const publishedGalleries = await ctx.db
			.query("portfolioGalleries")
			.withIndex("by_siteUrl_and_isPublished_and_portfolioOrder", (q) =>
				q.eq("siteUrl", gallery.siteUrl).eq("isPublished", true),
			)
			.take(PORTFOLIO_GALLERY_MAX);
		const otherPublishedGalleries = publishedGalleries.filter(
			(publishedGallery) => publishedGallery._id !== gallery._id,
		);
		const publishedRevisions = await Promise.all(
			otherPublishedGalleries.map((publishedGallery) =>
				getPortfolioRevision(ctx, publishedGallery.publishedRevisionId)
			),
		);
		const publishedPlacementCount = publishedRevisions.reduce((total, publishedRevision, index) => {
			if (!publishedRevision) throw new Error("Published portfolio revision not found");
			assertRevisionOwnership(publishedRevision, otherPublishedGalleries[index]);
			return total + publishedRevision.placementCount;
		}, revision.placementCount);
		if (publishedPlacementCount > PORTFOLIO_PUBLIC_PLACEMENT_MAX) {
			throw new Error(
				`A published portfolio cannot exceed ${PORTFOLIO_PUBLIC_PLACEMENT_MAX} images`,
			);
		}
		if (gallery.publishedRevisionId === revision._id && gallery.isVisible === true) {
			return { galleryId: gallery._id, revisionId: portfolioRevisionId(revision) };
		}

		const identity = await ctx.auth.getUserIdentity();
		if (!identity) throw new Error("Not authenticated");
		const now = Date.now();
		await ctx.db.patch(gallery._id, {
			publishedRevisionId: revision._id,
			isPublished: true,
			// Publishing also restores a previously unpublished (hidden) gallery.
			isVisible: true,
			publishedAt: now,
			publishedBy: identity.tokenIdentifier,
			updatedAt: now,
			updatedBy: identity.tokenIdentifier,
		});
		return { galleryId: gallery._id, revisionId: portfolioRevisionId(revision) };
	},
});

export const setVisibility = mutation({
	args: {
		galleryId: v.id("portfolioGalleries"),
		isVisible: v.boolean(),
	},
	handler: async (ctx, { galleryId, isVisible }) => {
		const gallery = await requireDocumentSiteAdmin(ctx, "portfolioGalleries", galleryId, "galleries");
		assertGalleryActive(gallery);
		const identity = await ctx.auth.getUserIdentity();
		if (!identity) throw new Error("Not authenticated");
		await ctx.db.patch(galleryId, {
			isVisible,
			updatedAt: Date.now(),
			updatedBy: identity.tokenIdentifier,
		});
		return { isVisible };
	},
});

export const remove = mutation({
	args: { galleryId: v.id("portfolioGalleries") },
	handler: async (ctx, { galleryId }) => {
		const gallery = await requireDocumentSiteAdmin(ctx, "portfolioGalleries", galleryId, "galleries");
		if (gallery.deletionRequestedAt === undefined) {
			const identity = await ctx.auth.getUserIdentity();
			if (!identity) throw new Error("Not authenticated");
			await ctx.db.insert("retiredPortfolioGalleryIdentities", {
				siteUrl: gallery.siteUrl,
				galleryId,
				slug: gallery.slug,
				deletedAt: Date.now(),
				deletedBy: identity.tokenIdentifier,
			});
			await ctx.db.patch(galleryId, {
				isPublished: false,
				isVisible: false,
				deletionRequestedAt: Date.now(),
			});
		}
		await ctx.runMutation(internal.portfolioGalleries._removeBatch, { galleryId });
		return null;
	},
});

export const _removeBatch = internalMutation({
	args: { galleryId: v.id("portfolioGalleries") },
	handler: async (ctx, { galleryId }) => {
		const gallery = await ctx.db.get(galleryId);
		if (!gallery?.deletionRequestedAt) return;
		let remaining = REMOVE_BATCH_SIZE;
		const placements = await ctx.db
			.query("portfolioPlacements")
			.withIndex("by_galleryId_and_revisionId", (q) => q.eq("galleryId", galleryId))
			.take(remaining);
		for (const placement of placements) await ctx.db.delete(placement._id);
		remaining -= placements.length;
		if (remaining > 0) {
			const revisions = await ctx.db
				.query("portfolioGalleryRevisions")
				.withIndex("by_galleryId_and_createdAt", (q) => q.eq("galleryId", galleryId))
				.take(remaining);
			for (const revision of revisions) await ctx.db.delete(revision._id);
			remaining -= revisions.length;
		}
		if (remaining > 0) {
			await ctx.db.delete(galleryId);
			return;
		}
		await ctx.scheduler.runAfter(0, internal.portfolioGalleries._removeBatch, { galleryId });
	},
});

export const getEditorState = query({
	args: { galleryId: v.id("portfolioGalleries") },
	handler: async (ctx, { galleryId }) => {
		const gallery = await requireDocumentSiteAdmin(ctx, "portfolioGalleries", galleryId, "galleries");
		assertGalleryActive(gallery);
		const [draft, published] = await Promise.all([
			loadEditorRevision(ctx, gallery, gallery.draftRevisionId),
			loadEditorRevision(ctx, gallery, gallery.publishedRevisionId),
		]);
		return {
			galleryId: gallery._id,
			slug: gallery.slug,
			portfolioOrder: gallery.portfolioOrder,
			isPublished: gallery.isPublished,
			isVisible: gallery.isVisible ?? true,
			draft,
			published,
			updatedAt: gallery.updatedAt,
			publishedAt: gallery.publishedAt ?? null,
		};
	},
});

export const getDraftPreview = query({
	args: { siteUrl: v.string(), galleryId: v.id("portfolioGalleries"), draftRevisionId: v.id("portfolioGalleryRevisions") },
	handler: async (ctx, { siteUrl, galleryId, draftRevisionId }) => {
		const gallery = await requireDocumentSiteAdmin(ctx, "portfolioGalleries", galleryId, "galleries");
		if (gallery.siteUrl !== siteUrl) throw new Error("Gallery not found");
		assertGalleryActive(gallery);
		const revision = await getPortfolioRevision(ctx, gallery.draftRevisionId);
		if (!revision || portfolioRevisionId(revision) !== draftRevisionId) {
			throw new Error("Draft changed. Save and open a new preview.");
		}
		return await loadPublicPortfolioGallery(ctx, gallery, revision);
	},
});

export const listForEditor = query({
	args: { siteUrl: v.string() },
	handler: async (ctx, { siteUrl }) => {
		const { client } = await requireSiteAdmin(ctx, siteUrl, "galleries");
		const galleries = await ctx.db
			.query("portfolioGalleries")
			.withIndex("by_siteUrl_and_portfolioOrder", (q) => q.eq("siteUrl", client.siteUrl))
			.take(PORTFOLIO_GALLERY_MAX + 1);
		if (galleries.length > PORTFOLIO_GALLERY_MAX) {
			throw new Error("Portfolio gallery limit exceeded");
		}
		return await Promise.all(galleries.filter((gallery) =>
			gallery.deletionRequestedAt === undefined
		).map(async (gallery) => {
			const [draft, published] = await Promise.all([
				getPortfolioRevision(ctx, gallery.draftRevisionId),
				getPortfolioRevision(ctx, gallery.publishedRevisionId),
			]);
			if (draft) assertRevisionOwnership(draft, gallery);
			if (published) assertRevisionOwnership(published, gallery);
			return {
				galleryId: gallery._id,
				slug: gallery.slug,
				portfolioOrder: gallery.portfolioOrder,
				isPublished: gallery.isPublished,
				isVisible: gallery.isVisible ?? true,
				draft: toEditorRevision(draft),
				published: toEditorRevision(published),
				updatedAt: gallery.updatedAt,
			};
		}));
	},
});

export const reorder = mutation({
	args: {
		siteUrl: v.string(),
		galleryIds: v.array(v.id("portfolioGalleries")),
	},
	handler: async (ctx, { siteUrl, galleryIds }) => {
		const { identity, client } = await requireSiteAdmin(ctx, siteUrl, "galleries");
		const galleries = (await ctx.db
			.query("portfolioGalleries")
			.withIndex("by_siteUrl_and_portfolioOrder", (q) => q.eq("siteUrl", client.siteUrl))
			.take(PORTFOLIO_GALLERY_MAX + 1))
			.filter((gallery) => gallery.deletionRequestedAt === undefined);
		if (
			galleries.length > PORTFOLIO_GALLERY_MAX
			|| galleryIds.length !== galleries.length
			|| new Set(galleryIds).size !== galleryIds.length
			|| galleries.some((gallery) => !galleryIds.includes(gallery._id))
		) throw new Error("Portfolio order must include every site gallery exactly once");

		const now = Date.now();
		for (const [portfolioOrder, galleryId] of galleryIds.entries()) {
			await ctx.db.patch(galleryId, {
				portfolioOrder,
				updatedAt: now,
				updatedBy: identity.tokenIdentifier,
			});
		}
		return null;
	},
});

async function loadPublishedNavigation(ctx: QueryCtx, siteUrl: string) {
		if (await isPublicSiteOffline(ctx, siteUrl)) return [];
		const galleries = await ctx.db.query("portfolioGalleries")
			.withIndex("by_siteUrl_and_isPublished_and_isVisible_and_portfolioOrder", (q) =>
				q.eq("siteUrl", siteUrl).eq("isPublished", true).eq("isVisible", true))
			.take(PORTFOLIO_GALLERY_MAX);
		return Promise.all(galleries.map(async (gallery) => {
			const revision = await getPortfolioRevision(ctx, gallery.publishedRevisionId);
			if (!revision) throw new Error("Published portfolio revision not found");
			assertRevisionOwnership(revision, gallery);
			const title = revision.title?.trim();
			if (!title) throw new Error("Published portfolio title is missing");
			const placement = await ctx.db.query("portfolioPlacements")
				.withIndex("by_revisionId_and_order", (q) => q.eq("revisionId", revision._id)).first();
			if (placement && (placement.galleryId !== gallery._id || placement.siteUrl !== siteUrl || placement.order !== 0)) {
				throw new Error("Portfolio preview ownership mismatch");
			}
			const asset = placement ? await ctx.db.get(placement.assetId) : null;
			if (placement && (!asset || asset.siteUrl !== siteUrl || asset.status !== "ready" || asset.intent !== "web" || !asset.derivatives?.card)) {
				throw new Error("Portfolio preview requires a ready web asset from the same site");
			}
			return { galleryId: gallery._id, revisionId: portfolioRevisionId(revision), title, slug: revision.slug, description: revision.description?.trim() || null, placementCount: revision.placementCount,
				preview: asset ? { assetId: asset.assetId, card: asset.derivatives!.card } : null,
				cover: asset && placement ? { key: placement.placementKey, assetId: asset.assetId, altText: placement.altText ?? null, caption: placement.caption ?? null, focalPoint: placement.focalPoint ?? null, width: asset.source.width, height: asset.source.height } : null };
		}));
}

export const listPublishedSummaries = query({
	args: { siteUrl: v.string() },
	handler: async (ctx, { siteUrl }) => (await loadPublishedNavigation(ctx, siteUrl)).map(({ title, slug, preview }) => ({ title, slug, preview })),
});

/** Collection navigation reads one cover per gallery, never the full archive. */
export const listPublishedNavigation = query({
	args: { siteUrl: v.string() },
	handler: async (ctx, { siteUrl }) => await loadPublishedNavigation(ctx, siteUrl),
});

export const listPublishedWithPlacements = query({
	args: { siteUrl: v.string() },
	handler: async (ctx, { siteUrl }) => {
		if (await isPublicSiteOffline(ctx, siteUrl)) return [];
		const galleries = await ctx.db
			.query("portfolioGalleries")
			.withIndex("by_siteUrl_and_isPublished_and_isVisible_and_portfolioOrder", (q) =>
				q.eq("siteUrl", siteUrl).eq("isPublished", true).eq("isVisible", true),
			)
			.take(PORTFOLIO_GALLERY_MAX);
		const revisions = await Promise.all(
			galleries.map((gallery) => getPortfolioRevision(ctx, gallery.publishedRevisionId)),
		);
		const placementCount = revisions.reduce((total, revision, index) => {
			if (!revision) throw new Error("Published portfolio revision not found");
			assertRevisionOwnership(revision, galleries[index]);
			return total + revision.placementCount;
		}, 0);
		if (placementCount > PORTFOLIO_PUBLIC_PLACEMENT_MAX) {
			throw new Error("Published portfolio image limit exceeded");
		}
		return await Promise.all(galleries.map(async (gallery, index) => {
			const revision = revisions[index];
			if (!revision) throw new Error("Published portfolio revision not found");
			return await loadPublicPortfolioGallery(ctx, gallery, revision);
		}));
	},
});

export const getPublishedBySlug = query({
	args: { siteUrl: v.string(), slug: v.string() },
	handler: async (ctx, { siteUrl, slug }) => {
		if (await isPublicSiteOffline(ctx, siteUrl)) return null;
		const gallery = await ctx.db
			.query("portfolioGalleries")
			.withIndex("by_siteUrl_and_slug", (q) => q.eq("siteUrl", siteUrl).eq("slug", slug))
			.unique();
		if (!gallery?.isPublished || gallery.isVisible !== true || !gallery.publishedRevisionId) return null;
		const revision = await getPortfolioRevision(ctx, gallery.publishedRevisionId);
		if (!revision) throw new Error("Published portfolio revision not found");
		return await loadPublicPortfolioGallery(ctx, gallery, revision);
	},
});
