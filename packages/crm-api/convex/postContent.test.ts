/// <reference types="vite/client" />
// @vitest-environment edge-runtime

import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { preparePostRevision } from "./helpers/postContentIntegrity";
import type { PostDraft } from "./helpers/postContentValidators";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const SITE_A = { siteUrl: "site-a.example", email: "admin-a@example.com" };
const SITE_B = { siteUrl: "site-b.example", email: "admin-b@example.com" };
const ASSET_A = "123e4567-e89b-42d3-a456-426614174000";
const ASSET_B = "223e4567-e89b-42d3-a456-426614174001";
const ASSET_C = "323e4567-e89b-42d3-a456-426614174002";

describe("public Blog pagination", () => {
	test("reaches posts beyond the first twelve without exposing drafts or another tenant", async () => {
		const { t, adminA, adminB } = await setup();
		const author = await createAuthor(adminA, SITE_A.siteUrl, "page-author", "page-author");
		for (let index = 0; index < 14; index++) {
			const post = await createPost(adminA, SITE_A.siteUrl, `page-post-${index}`, completePost(author.documentId, {
				slug: `page-post-${index}`, displayPublishedAt: index * 1_000,
			}));
			await publishPost(adminA, post.documentId, post.revisionId);
		}
		await createPost(adminA, SITE_A.siteUrl, "private-draft", completePost(author.documentId, { slug: "private-draft" }));
		const otherAuthor = await createAuthor(adminB, SITE_B.siteUrl, "other-author", "other-author");
		const other = await createPost(adminB, SITE_B.siteUrl, "other-post", completePost(otherAuthor.documentId, { slug: "other-post" }));
		await publishPost(adminB, other.documentId, other.revisionId);
		const first = await t.query(api.postContent.listPublishedPage, { siteUrl: SITE_A.siteUrl, pageNumber: 1, limit: 12 });
		const second = await t.query(api.postContent.listPublishedPage, { siteUrl: SITE_A.siteUrl, pageNumber: 2, limit: 12 });
		expect(first).toMatchObject({ totalCount: 14, hasNext: true });
		expect(first.posts).toHaveLength(12);
		expect(second).toMatchObject({ totalCount: 14, hasNext: false });
		expect(second.posts.map((post) => post.payload.slug)).toEqual(["page-post-1", "page-post-0"]);
		expect(new Set([...first.posts, ...second.posts].map((post) => post.payload.slug)).size).toBe(14);
		expect(await t.query(api.postContent.listPublishedPage, { siteUrl: SITE_A.siteUrl, pageNumber: 3, limit: 12 })).toEqual({ posts: [], totalCount: 14, hasNext: false });
		for (const forbidden of ["private-draft", "other-post", "body", "documentId"]) {
			expect(JSON.stringify([first, second])).not.toContain(`"${forbidden}"`);
		}
	});

	test.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER])("rejects invalid page %s", async (pageNumber) => {
		const { t } = await setup();
		await expect(t.query(api.postContent.listPublishedPage, { siteUrl: SITE_A.siteUrl, pageNumber, limit: 12 })).rejects.toThrow("page must be a positive safe integer");
	});

	test("retains the per-page read bound", async () => {
		const { t } = await setup();
		await expect(t.query(api.postContent.listPublishedPage, { siteUrl: SITE_A.siteUrl, pageNumber: 1, limit: 13 })).rejects.toThrow("between 1 and 12");
	});
});

function readyAsset(siteUrl: string, assetId: string, filename: string) {
	const prefix = `sites/${siteUrl}/web/${assetId}/`;
	return {
		assetId,
		originalFilename: filename,
		source: {
			contentType: "image/jpeg" as const,
			sizeBytes: 1_000_000,
			width: 3000,
			height: 2000,
		},
		master: {
			key: `${prefix}master.webp`,
			contentType: "image/webp" as const,
			sizeBytes: 700_000,
			width: 3000,
			height: 2000,
		},
		derivatives: {
			thumb: {
				key: `${prefix}thumb.webp`,
				contentType: "image/webp" as const,
				width: 320,
				height: 213,
			},
			card: {
				key: `${prefix}card.webp`,
				contentType: "image/webp" as const,
				width: 768,
				height: 512,
			},
			display1280: {
				key: `${prefix}display-1280.webp`,
				contentType: "image/webp" as const,
				width: 1280,
				height: 853,
			},
			display2048: {
				key: `${prefix}display-2048.webp`,
				contentType: "image/webp" as const,
				width: 2048,
				height: 1365,
			},
			display2560: {
				key: `${prefix}display-2560.webp`,
				contentType: "image/webp" as const,
				width: 2560,
				height: 1707,
			},
		},
	};
}

async function setup() {
	const t = convexTest(schema, modules);
	for (const site of [SITE_A, SITE_B]) {
		await t.mutation(internal.platform.seedClient, {
			name: site.siteUrl,
			email: site.email,
			siteUrl: site.siteUrl,
			tier: "full",
			subscriptionStatus: "active",
			adminEmails: [site.email],
			role: "client",
		});
	}
	const adminA = t.withIdentity({ subject: SITE_A.email, email: SITE_A.email, emailVerified: true });
	const adminB = t.withIdentity({ subject: SITE_B.email, email: SITE_B.email, emailVerified: true });
	const [assetA, assetB, assetC] = await Promise.all([
		adminA.mutation(api.mediaAssets.registerReadyWebAsset, {
			siteUrl: SITE_A.siteUrl,
			asset: readyAsset(SITE_A.siteUrl, ASSET_A, "secret-original-a.jpg"),
		}),
		adminB.mutation(api.mediaAssets.registerReadyWebAsset, {
			siteUrl: SITE_B.siteUrl,
			asset: readyAsset(SITE_B.siteUrl, ASSET_B, "secret-original-b.jpg"),
		}),
		adminA.mutation(api.mediaAssets.registerReadyWebAsset, {
			siteUrl: SITE_A.siteUrl,
			asset: readyAsset(SITE_A.siteUrl, ASSET_C, "secret-original-c.jpg"),
		}),
	]);
	return { t, adminA, adminB, assetA, assetB, assetC };
}

type Setup = Awaited<ReturnType<typeof setup>>;
type Admin = Setup["adminA"];

function paragraph(key: string, text: string) {
	return {
		type: "paragraph" as const,
		key,
		children: [{ type: "text" as const, key: `${key}-text`, text, marks: [] }],
	};
}

function imageBlock(
	key: string,
	assetId: Id<"mediaAssets">,
	altText = `Image ${key}`,
) {
	return {
		type: "image" as const,
		key,
		assetId,
		altText,
	};
}

function emptyPost(overrides: Omit<Partial<PostDraft>, "kind"> = {}): PostDraft {
	return {
		kind: "post",
		equipment: [],
		materials: [],
		categories: [],
		body: { version: 1, blocks: [] },
		...overrides,
	};
}

function completePost(
	authorDocumentId: Id<"contentDocuments">,
	overrides: Omit<Partial<PostDraft>, "kind" | "authorDocumentId"> = {},
): PostDraft {
	return emptyPost({
		title: "A Field Note",
		slug: "a-field-note",
		format: "essay",
		presentation: "standard",
		displayPublishedAt: 1_000,
		summary: "A concise public summary.",
		authorDocumentId,
		body: { version: 1, blocks: [paragraph("opening", "First paragraph.")] },
		...overrides,
	});
}

async function createAuthor(
	admin: Admin,
	siteUrl: string,
	documentKey: string,
	slug: string,
	publish = true,
) {
	const created = await admin.mutation(api.blogContent.createDraft, {
		siteUrl,
		documentKey,
		draft: {
			kind: "author",
			name: `Author ${slug}`,
			slug,
			bio: { version: 1, blocks: [paragraph("bio", "An author biography.")] },
		},
	});
	if (publish) {
		await admin.mutation(api.blogContent.publish, {
			documentId: created.documentId,
			draftRevisionId: created.revisionId,
		});
	}
	return created;
}

async function createCategory(
	admin: Admin,
	siteUrl: string,
	documentKey: string,
	title: string,
	slug: string,
	publish = true,
) {
	const created = await admin.mutation(api.blogContent.createDraft, {
		siteUrl,
		documentKey,
		draft: { kind: "category", title, slug },
	});
	if (publish) {
		await admin.mutation(api.blogContent.publish, {
			documentId: created.documentId,
			draftRevisionId: created.revisionId,
		});
	}
	return created;
}

async function createPost(
	admin: Admin,
	siteUrl: string,
	documentKey: string,
	draft: PostDraft,
) {
	return await admin.mutation(api.postContent.createDraft, {
		siteUrl,
		documentKey,
		draft,
	});
}

async function savePost(
	admin: Admin,
	documentId: Id<"contentDocuments">,
	draft: PostDraft,
	expectedDraftRevisionId?: Id<"contentRevisions">,
) {
	return await admin.mutation(api.postContent.saveDraft, {
		documentId,
		...(expectedDraftRevisionId ? { expectedDraftRevisionId } : {}),
		draft,
	});
}

async function publishPost(
	admin: Admin,
	documentId: Id<"contentDocuments">,
	draftRevisionId: Id<"contentRevisions">,
) {
	return await admin.mutation(api.postContent.publish, {
		documentId,
		draftRevisionId,
	});
}

async function expectError(operation: Promise<unknown>, message: RegExp) {
	await expect(operation).rejects.toThrow(message);
}

describe("tenant-scoped Post content graphs", () => {
	test("preserves automatic excerpt ownership through saved revisions and integrity checks", async () => {
		const { adminA } = await setup();
		const draft = { ...emptyPost({ summary: "Generated excerpt" }), summarySource: "body" as const };
		const prepared = await preparePostRevision(draft);
		const legacy = await preparePostRevision(emptyPost({ summary: "Generated excerpt" }));
		expect(prepared.checksum).not.toBe(legacy.checksum);
		expect(prepared.payload.summaryChecksum).not.toBe(legacy.payload.summaryChecksum);
		const created = await createPost(adminA, SITE_A.siteUrl, "automatic-excerpt", draft);
		expect((await adminA.query(api.postContent.getEditorState, { documentId: created.documentId }))?.draft?.draft).toMatchObject({ summarySource: "body", summary: "Generated excerpt" });
		const saved = await savePost(adminA, created.documentId, { ...draft, title: "Reopened draft" }, created.revisionId);
		expect((await adminA.query(api.postContent.getEditorState, { documentId: created.documentId }))?.draft).toMatchObject({ revisionId: saved.revisionId, draft: { summarySource: "body" } });
	});

	test("publishes owner-authored posts from same-site published settings without creating authors", async () => {
		const { t, adminA, adminB } = await setup();
		const settings = (artistName: string) => ({ artistName, siteTitle: "Journal", tagline: "Field notes", seoDescription: "A local journal." });
		const ownerA = await adminA.mutation(api.content.saveSiteSettingsDraft, { siteUrl: SITE_A.siteUrl, payload: settings("Artist A") });
		await adminA.mutation(api.content.publishSiteSettings, { siteUrl: SITE_A.siteUrl, draftRevisionId: ownerA.revisionId });
		const ownerB = await adminB.mutation(api.content.saveSiteSettingsDraft, { siteUrl: SITE_B.siteUrl, payload: settings("Business B") });
		await adminB.mutation(api.content.publishSiteSettings, { siteUrl: SITE_B.siteUrl, draftRevisionId: ownerB.revisionId });
		const draft = { ...emptyPost({ title: "Owner note", slug: "owner-note", format: "essay", presentation: "standard", displayPublishedAt: 1_000, summary: "An owner-authored note.", body: { version: 1, blocks: [paragraph("opening", "From the owner.")] } }), authorSource: "siteSettings" as const };
		await expectError(t.mutation(api.postContent.createDraft, { siteUrl: SITE_A.siteUrl, documentKey: "unauth-owner", draft }), /not authenticated/i);
		await expectError(createPost(adminB, SITE_A.siteUrl, "other-owner", draft), /not authorized/i);
		const created = await createPost(adminA, SITE_A.siteUrl, "owner-note", draft);
		await publishPost(adminA, created.documentId, created.revisionId);
		const other = await createPost(adminB, SITE_B.siteUrl, "owner-note", draft);
		await publishPost(adminB, other.documentId, other.revisionId);
		const read = () => t.query(api.postContent.getPublishedBySlug, { siteUrl: SITE_A.siteUrl, slug: "owner-note" });
		expect((await read())?.payload.author).toEqual({ kind: "author", name: "Artist A", slug: "site-owner" });
		expect((await t.query(api.postContent.listPublishedPage, { siteUrl: SITE_B.siteUrl, pageNumber: 1, limit: 10 })).posts[0].payload.author).toEqual({ name: "Business B", slug: "site-owner" });
		const updated = await adminA.mutation(api.content.saveSiteSettingsDraft, { siteUrl: SITE_A.siteUrl, payload: settings("New published name") });
		expect((await read())?.payload.author.name).toBe("Artist A");
		await adminA.mutation(api.content.publishSiteSettings, { siteUrl: SITE_A.siteUrl, draftRevisionId: updated.revisionId });
		expect((await read())?.payload.author.name).toBe("New published name");
		expect((await t.query(api.postContent.listPublishedPage, { siteUrl: SITE_A.siteUrl, pageNumber: 1, limit: 10 })).posts[0].payload.author.name).toBe("New published name");
		expect((await adminA.query(api.postContent.getEditorState, { documentId: created.documentId }))?.published?.draft).toMatchObject({ authorSource: "siteSettings" });
		expect(await adminA.query(api.blogContent.listForEditor, { siteUrl: SITE_A.siteUrl, kind: "author" })).toEqual([]);
	});

	test("requires published owner settings and keeps explicit-author validation intact", async () => {
		const { adminA } = await setup();
		const draft = { ...emptyPost({ title: "Owner note", slug: "owner-note", format: "essay", presentation: "standard", displayPublishedAt: 1_000, summary: "An owner-authored note.", body: { version: 1, blocks: [paragraph("opening", "From the owner.")] } }), authorSource: "siteSettings" as const };
		const created = await createPost(adminA, SITE_A.siteUrl, "owner-gates", draft);
		await expectError(publishPost(adminA, created.documentId, created.revisionId), /publish.*site settings/i);
		await adminA.mutation(api.content.saveSiteSettingsDraft, { siteUrl: SITE_A.siteUrl, payload: { artistName: "Private draft name" } });
		await expectError(publishPost(adminA, created.documentId, created.revisionId), /publish.*site settings/i);
		const explicit = await createAuthor(adminA, SITE_A.siteUrl, "explicit-author", "explicit-author");
		await expectError(savePost(adminA, created.documentId, { ...draft, authorDocumentId: explicit.documentId }, created.revisionId), /author source.*explicit author/i);
		const { authorSource: _authorSource, ...withoutAuthor } = draft;
		const missing = await savePost(adminA, created.documentId, withoutAuthor, created.revisionId);
		await expectError(publishPost(adminA, created.documentId, missing.revisionId), /author is required/i);
		const legacy = await savePost(adminA, created.documentId, { ...withoutAuthor, authorDocumentId: explicit.documentId }, missing.revisionId);
		await publishPost(adminA, created.documentId, legacy.revisionId);
		expect((await adminA.query(api.postContent.getPublishedBySlug, { siteUrl: SITE_A.siteUrl, slug: "owner-note" }))?.payload.author.name).toBe("Author explicit-author");
	});

	test("covers the owner-author marker in both revision integrity checksums", async () => {
		const legacy = await preparePostRevision(emptyPost());
		const marked = await preparePostRevision({ ...emptyPost(), authorSource: "siteSettings" });
		expect(marked.checksum).not.toBe(legacy.checksum);
		expect(marked.payload.summaryChecksum).not.toBe(legacy.payload.summaryChecksum);
		expect(marked.payload).toMatchObject({ authorSource: "siteSettings", hasAuthor: false, referenceCount: 0 });
	});

	test("retains v1 checksum compatibility for ordered Post graphs", async () => {
		// Captured from main before consolidating preparation; ordering and empty fields are intentional.
		const prepared = await preparePostRevision(emptyPost({
			title: "A field note 🌲", slug: "field-note", displayPublishedAt: 0,
			format: "technicalNote", presentation: "technical",
			summary: "  A summary.  ", seoTitle: "", seoDescription: "Description",
			authorDocumentId: "author-1" as Id<"contentDocuments">,
			categories: [
				{ key: "category-2", documentId: "category-2" as Id<"contentDocuments"> },
				{ key: "category-1", documentId: "category-1" as Id<"contentDocuments"> },
			],
			mainImage: { key: "main", assetId: "asset-main" as Id<"mediaAssets">, altText: "", caption: "Main" },
			body: { version: 1, blocks: [
				{ type: "paragraph", key: "p1", children: [
					{ type: "text", key: "t1", text: "First\n paragraph", marks: [] },
				] },
				imageBlock("image1", "asset-body" as Id<"mediaAssets">, "Body"),
			] },
			equipment: [{ key: "second", label: "Camera", details: "" }, { key: "first" }],
			materials: [{ key: "paper", details: "Matte" }],
		}));
		expect(prepared.checksum).toBe("c778bb25a0ade4a5dd64cdb5688b094e0ab2be2dff90dcd8755061f0f60e0d09");
		expect(prepared.payload).toMatchObject({
			summaryChecksum: "ed62fb9a4654c93b051701c61f1aeb427bc5b6593af50c184dcc56d16ccf7e6f",
			excerpt: "A summary.", bodyBlockCount: 2, categoryCount: 2,
			equipmentCount: 2, materialCount: 1, mediaPlacementCount: 2, referenceCount: 3,
			hasAuthor: true, hasMainImage: true,
		});
	});

	test("requires authentication and keeps editor operations inside one tenant", async () => {
		const { t, adminA, adminB } = await setup();
		await expectError(
			t.mutation(api.postContent.createDraft, {
				siteUrl: SITE_A.siteUrl,
				documentKey: "unauthenticated",
				draft: emptyPost(),
			}),
			/not authenticated/i,
		);
		const local = await createPost(
			adminA,
			SITE_A.siteUrl,
			"local-post",
			emptyPost(),
		);
		await expectError(
			adminB.query(api.postContent.getEditorState, {
				documentId: local.documentId,
			}),
			/not authorized/i,
		);
		await expectError(
			adminA.query(api.postContent.listForEditor, {
				siteUrl: SITE_B.siteUrl,
			}),
			/not authorized/i,
		);
	});

	test("deduplicates exact create and save retries while rejecting stale changes", async () => {
		const { t, adminA } = await setup();
		const author = await createAuthor(
			adminA,
			SITE_A.siteUrl,
			"author-idempotency",
			"author-idempotency",
		);
		const initial = completePost(author.documentId);
		const created = await createPost(
			adminA,
			SITE_A.siteUrl,
			"post-idempotency",
			initial,
		);
		expect(
			await createPost(
				adminA,
				SITE_A.siteUrl,
				"post-idempotency",
				initial,
			),
		).toEqual(created);
		expect(
			await savePost(adminA, created.documentId, initial, created.revisionId),
		).toEqual(created);

		const changedDraft = completePost(author.documentId, {
			title: "A Changed Field Note",
		});
		const changed = await savePost(
			adminA,
			created.documentId,
			changedDraft,
			created.revisionId,
		);
		expect(
			await savePost(
				adminA,
				created.documentId,
				changedDraft,
				created.revisionId,
			),
		).toEqual(changed);
		await expectError(
			savePost(
				adminA,
				created.documentId,
				completePost(author.documentId, { title: "Stale change" }),
				created.revisionId,
			),
			/conflict/i,
		);
		const revisionCount = await t.run(async (ctx) =>
			(
				await ctx.db
					.query("contentRevisions")
					.withIndex("by_documentId_and_createdAt", (q) =>
						q.eq("documentId", created.documentId),
					)
					.collect()
			).length,
		);
		expect(revisionCount).toBe(1);
	});

	test("stores incomplete drafts but applies semantic gates only at publish", async () => {
		const { adminA } = await setup();
		const incomplete = await createPost(
			adminA,
			SITE_A.siteUrl,
			"incomplete-post",
			emptyPost(),
		);
		await expectError(
			publishPost(adminA, incomplete.documentId, incomplete.revisionId),
			/format is required/i,
		);

		const author = await createAuthor(
			adminA,
			SITE_A.siteUrl,
			"author-gates",
			"author-gates",
		);
		const project = await savePost(
			adminA,
			incomplete.documentId,
			completePost(author.documentId, {
				slug: "incomplete-post",
				format: "projectStory",
				presentation: "caseStudy",
			}),
			incomplete.revisionId,
		);
		await expectError(
			publishPost(adminA, incomplete.documentId, project.revisionId),
			/brief is required/i,
		);
	});

	test("supports the three registered formats and rejects incompatible presentations", async () => {
		const { adminA } = await setup();
		const author = await createAuthor(
			adminA,
			SITE_A.siteUrl,
			"author-formats",
			"author-formats",
		);
		const drafts: Array<[string, PostDraft]> = [
			[
				"essay",
				completePost(author.documentId, {
					slug: "essay",
					format: "essay",
					presentation: "behindTheScenes",
				}),
			],
			[
				"project-story",
				completePost(author.documentId, {
					slug: "project-story",
					format: "projectStory",
					presentation: "clientStory",
					brief: "The assignment.",
					approach: "The process.",
					outcome: "The result.",
				}),
			],
			[
				"technical-note",
				completePost(author.documentId, {
					slug: "technical-note",
					format: "technicalNote",
					presentation: "technical",
					equipment: [{ key: "camera", label: "Camera", details: "35mm" }],
				}),
			],
			[
				"technical-note-without-invented-items",
				completePost(author.documentId, {
					slug: "technical-note-without-invented-items",
					format: "technicalNote",
					presentation: "technical",
				}),
			],
		];
		for (const [documentKey, draft] of drafts) {
			const created = await createPost(
				adminA,
				SITE_A.siteUrl,
				documentKey,
				draft,
			);
			await expect(
				publishPost(adminA, created.documentId, created.revisionId),
			).resolves.toMatchObject({ documentId: created.documentId });
		}

		const incompatible = await createPost(
			adminA,
			SITE_A.siteUrl,
			"incompatible-format",
			completePost(author.documentId, {
				slug: "incompatible-format",
				format: "essay",
				presentation: "caseStudy",
			}),
		);
		await expectError(
			publishPost(
				adminA,
				incompatible.documentId,
				incompatible.revisionId,
			),
			/presentation does not match/i,
		);

		const technicalWithCredits = await createPost(
			adminA,
			SITE_A.siteUrl,
			"technical-with-project-fields",
			completePost(author.documentId, {
				slug: "technical-with-project-fields",
				format: "technicalNote",
				presentation: "technical",
				credits: "A Project Story-only credit line.",
				equipment: [{ key: "camera", label: "Camera" }],
			}),
		);
		await expectError(
			publishPost(
				adminA,
				technicalWithCredits.documentId,
				technicalWithCredits.revisionId,
			),
			/Technical Notes cannot publish Project Story/i,
		);
	});

	test("reconstructs ordered body, media, and category rows exactly", async () => {
		const { t, adminA, assetA, assetC } = await setup();
		const author = await createAuthor(
			adminA,
			SITE_A.siteUrl,
			"author-ordered",
			"author-ordered",
		);
		const firstCategory = await createCategory(
			adminA,
			SITE_A.siteUrl,
			"category-first",
			"First Category",
			"first-category",
		);
		const secondCategory = await createCategory(
			adminA,
			SITE_A.siteUrl,
			"category-second",
			"Second Category",
			"second-category",
		);
		const draft = completePost(author.documentId, {
			slug: "ordered-graph",
			categories: [
				{ key: "second", documentId: secondCategory.documentId },
				{ key: "first", documentId: firstCategory.documentId },
			],
			mainImage: {
				key: "hero",
				assetId: assetC.id,
				altText: "A public hero",
			},
			body: {
				version: 1,
				blocks: [
					paragraph("opening", "Opening paragraph."),
					{
						type: "image",
						key: "inline-image",
						assetId: assetA.id,
						altText: "An inline photograph",
						caption: "Second in the sequence",
					},
					{
						type: "heading",
						key: "closing",
						level: 2,
						children: [
							{
								type: "text",
								key: "closing-text",
								text: "Closing",
								marks: [],
							},
						],
					},
				],
			},
		});
		const created = await createPost(
			adminA,
			SITE_A.siteUrl,
			"ordered-graph",
			draft,
		);
		const editor = await adminA.query(api.postContent.getEditorState, {
			documentId: created.documentId,
		});
		expect(editor.draft?.draft.body.blocks.map((block) => block.key)).toEqual([
			"opening",
			"inline-image",
			"closing",
		]);
		expect(editor.draft?.draft.categories.map(({ key }) => key)).toEqual([
			"second",
			"first",
		]);
		await publishPost(adminA, created.documentId, created.revisionId);
		const detail = await t.query(api.postContent.getPublishedBySlug, {
			siteUrl: SITE_A.siteUrl,
			slug: "ordered-graph",
		});
		expect(detail?.payload.body.blocks.map((block) => block.key)).toEqual([
			"opening",
			"inline-image",
			"closing",
		]);
		expect(detail?.payload.categories.map(({ slug }) => slug)).toEqual([
			"second-category",
			"first-category",
		]);
		expect(detail?.payload.mainImage?.asset.assetId).toBe(ASSET_C);
		const image = detail?.payload.body.blocks[1];
		expect(image?.type).toBe("image");
		if (image?.type === "image") expect(image.asset.assetId).toBe(ASSET_A);
	});

	test("requires same-tenant ready assets and published supporting records", async () => {
		const { t, adminA, assetA, assetB } = await setup();
		const author = await createAuthor(
			adminA,
			SITE_A.siteUrl,
			"author-unpublished",
			"author-unpublished",
			false,
		);
		const category = await createCategory(
			adminA,
			SITE_A.siteUrl,
			"category-unpublished",
			"Unpublished",
			"unpublished",
			false,
		);
		await expectError(
			createPost(
				adminA,
				SITE_A.siteUrl,
				"foreign-asset",
				completePost(author.documentId, {
					slug: "foreign-asset",
					mainImage: {
						key: "hero",
						assetId: assetB.id,
						altText: "Foreign",
					},
				}),
			),
			/ready media assets? from the same site/i,
		);
		await t.run(async (ctx) => {
			await ctx.db.patch(assetA.id, { status: "deleting" });
		});
		await expectError(
			createPost(
				adminA,
				SITE_A.siteUrl,
				"not-ready-asset",
				completePost(author.documentId, {
					slug: "not-ready-asset",
					mainImage: {
						key: "hero",
						assetId: assetA.id,
						altText: "Not ready",
					},
				}),
			),
			/ready media assets? from the same site/i,
		);
		await t.run(async (ctx) => {
			await ctx.db.patch(assetA.id, { status: "ready" });
		});

		const post = await createPost(
			adminA,
			SITE_A.siteUrl,
			"unpublished-relations",
			completePost(author.documentId, {
				slug: "unpublished-relations",
				categories: [{ key: "category", documentId: category.documentId }],
			}),
		);
		await expectError(
			publishPost(adminA, post.documentId, post.revisionId),
			/author references must be published/i,
		);
		await adminA.mutation(api.blogContent.publish, {
			documentId: author.documentId,
			draftRevisionId: author.revisionId,
		});
		await expectError(
			publishPost(adminA, post.documentId, post.revisionId),
			/category references must be published/i,
		);
		await adminA.mutation(api.blogContent.publish, {
			documentId: category.documentId,
			draftRevisionId: category.revisionId,
		});
		await expect(
			publishPost(adminA, post.documentId, post.revisionId),
		).resolves.toMatchObject({ documentId: post.documentId });
	});

	test("keeps drafts private and strips internal graph and media fields from public reads", async () => {
		const { t, adminA, assetA, assetC } = await setup();
		const author = await createAuthor(
			adminA,
			SITE_A.siteUrl,
			"author-public",
			"author-public",
		);
		const category = await createCategory(
			adminA,
			SITE_A.siteUrl,
			"category-public",
			"Public Category",
			"public-category",
		);
		const draft = completePost(author.documentId, {
			slug: "public-post",
			categories: [{ key: "public", documentId: category.documentId }],
			mainImage: {
				key: "hero",
				assetId: assetC.id,
				altText: "Hero image",
			},
			body: {
				version: 1,
				blocks: [
					paragraph("public-copy", "Published copy."),
					{
						type: "image",
						key: "public-image",
						assetId: assetA.id,
						altText: "Public image",
					},
				],
			},
		});
		const post = await createPost(
			adminA,
			SITE_A.siteUrl,
			"public-post",
			draft,
		);
		expect(
			await t.query(api.postContent.getPublishedBySlug, {
				siteUrl: SITE_A.siteUrl,
				slug: "public-post",
			}),
		).toBeNull();
		await publishPost(adminA, post.documentId, post.revisionId);
		await savePost(
			adminA,
			post.documentId,
			{ ...draft, title: "PRIVATE DRAFT TITLE" },
		);

		const detail = await t.query(api.postContent.getPublishedBySlug, {
			siteUrl: SITE_A.siteUrl,
			slug: "public-post",
		});
		const { posts: list } = await t.query(api.postContent.listPublishedPage, {
			siteUrl: SITE_A.siteUrl,
			pageNumber: 1,
			limit: 10,
		});
		expect(detail?.payload.title).toBe("A Field Note");
		expect(list).toHaveLength(1);
		expect("body" in (list[0]?.payload ?? {})).toBe(false);
		const serialized = JSON.stringify({ detail, list });
		for (const forbidden of [
			post.documentId,
			author.documentId,
			category.documentId,
			assetA.id,
			assetC.id,
			"PRIVATE DRAFT TITLE",
			"secret-original-a.jpg",
			"secret-original-c.jpg",
			"master.webp",
			"createdBy",
			"updatedBy",
			"checksum",
		]) {
			expect(serialized).not.toContain(forbidden);
		}
	});

	test("treats invalid and missing slugs as absent while keeping published slugs authoritative", async () => {
		const { t, adminA } = await setup();
		const author = await createAuthor(
			adminA,
			SITE_A.siteUrl,
			"author-slugs",
			"author-slugs",
		);
		expect(
			await t.query(api.postContent.getPublishedBySlug, {
				siteUrl: SITE_A.siteUrl,
				slug: " Not Canonical ",
			}),
		).toBeNull();
		expect(
			await t.query(api.postContent.getPublishedBySlug, {
				siteUrl: SITE_A.siteUrl,
				slug: "missing",
			}),
		).toBeNull();
		const first = await createPost(
			adminA,
			SITE_A.siteUrl,
			"first-slug",
			completePost(author.documentId, { slug: "reserved-slug" }),
		);
		await expectError(
			createPost(
				adminA,
				SITE_A.siteUrl,
				"second-slug",
				completePost(author.documentId, { slug: "reserved-slug" }),
			),
			/slug .* reserved/i,
		);
		await publishPost(adminA, first.documentId, first.revisionId);
		const changed = await savePost(
			adminA,
			first.documentId,
			completePost(author.documentId, { slug: "changed-slug" }),
		);
		const editor = await adminA.query(api.postContent.getEditorState, {
			documentId: first.documentId,
		});
		expect(editor.slug).toBe("reserved-slug");
		expect(editor.draft?.draft.slug).toBe("changed-slug");
		expect(changed.revisionId).toBe(editor.draft?.revisionId);
	});

	test("makes exact publish retries harmless without overwriting a newer draft", async () => {
		const { adminA } = await setup();
		const author = await createAuthor(
			adminA,
			SITE_A.siteUrl,
			"author-retries",
			"author-retries",
		);
		const draft = completePost(author.documentId, { slug: "retry-post" });
		const post = await createPost(
			adminA,
			SITE_A.siteUrl,
			"retry-post",
			draft,
		);
		const published = await publishPost(
			adminA,
			post.documentId,
			post.revisionId,
		);
		expect(
			await publishPost(adminA, post.documentId, post.revisionId),
		).toEqual(published);
		const newer = await savePost(adminA, post.documentId, {
			...draft,
			title: "Newer private draft",
		});
		await expectError(
			publishPost(adminA, post.documentId, post.revisionId),
			/conflict/i,
		);
		expect(
			(
				await adminA.query(api.postContent.getEditorState, {
					documentId: post.documentId,
				})
			).draft?.revisionId,
		).toBe(newer.revisionId);
		await expect(
			publishPost(adminA, post.documentId, newer.revisionId),
		).resolves.toEqual({ documentId: post.documentId, revisionId: newer.revisionId });
	});

	test("fails closed on cross-owned revisions and missing, orphaned, or mismatched graph rows", async () => {
		const { t, adminA, adminB, assetA } = await setup();
		const authorA = await createAuthor(
			adminA,
			SITE_A.siteUrl,
			"author-corruption-a",
			"author-corruption-a",
		);
		const authorB = await createAuthor(
			adminB,
			SITE_B.siteUrl,
			"author-corruption-b",
			"author-corruption-b",
		);
		const local = await createPost(
			adminA,
			SITE_A.siteUrl,
			"cross-owned-local",
			completePost(authorA.documentId, { slug: "cross-owned-local" }),
		);
		const foreign = await createPost(
			adminB,
			SITE_B.siteUrl,
			"cross-owned-foreign",
			completePost(authorB.documentId, { slug: "cross-owned-foreign" }),
		);
		await t.run(async (ctx) => {
			await ctx.db.patch(local.documentId, { draftRevisionId: foreign.revisionId });
		});
		await expectError(
			adminA.query(api.postContent.getEditorState, {
				documentId: local.documentId,
			}),
			/ownership mismatch/i,
		);

		const missing = await createPost(
			adminA,
			SITE_A.siteUrl,
			"missing-row",
			completePost(authorA.documentId, { slug: "missing-row" }),
		);
		await t.run(async (ctx) => {
			const row = await ctx.db
				.query("contentBlocks")
				.withIndex("by_revisionId_and_order", (q) =>
					q.eq("revisionId", missing.revisionId),
				)
				.first();
			if (!row) throw new Error("Expected a body row");
			await ctx.db.delete(row._id);
		});
		await expectError(
			adminA.query(api.postContent.getEditorState, {
				documentId: missing.documentId,
			}),
			/(payload does not match its graph|summary checksum mismatch)/i,
		);

		const orphaned = await createPost(
			adminA,
			SITE_A.siteUrl,
			"orphaned-row",
			completePost(authorA.documentId, { slug: "orphaned-row" }),
		);
		await t.run(async (ctx) => {
			await ctx.db.insert("contentMediaPlacements", {
				siteUrl: SITE_A.siteUrl,
				documentId: orphaned.documentId,
				revisionId: orphaned.revisionId,
				assetId: assetA.id,
				placementKey: "orphan",
				role: "body",
				order: 0,
				altText: "Orphaned placement",
			});
		});
		await expectError(
			adminA.query(api.postContent.getEditorState, {
				documentId: orphaned.documentId,
			}),
			/orphan placement/i,
		);

		const mismatched = await createPost(
			adminA,
			SITE_A.siteUrl,
			"mismatched-count",
			completePost(authorA.documentId, { slug: "mismatched-count" }),
		);
		await t.run(async (ctx) => {
			const revision = await ctx.db.get(mismatched.revisionId);
			if (
				!revision
				|| !("kind" in revision.payload)
				|| revision.payload.kind !== "post"
			) throw new Error("Expected a Post revision");
			await ctx.db.patch(revision._id, {
				payload: {
					...revision.payload,
					bodyBlockCount: revision.payload.bodyBlockCount + 1,
				},
			});
		});
		await expectError(
			adminA.query(api.postContent.getEditorState, {
				documentId: mismatched.documentId,
			}),
			/(payload does not match its graph|summary checksum mismatch)/i,
		);
	});

	test("blocks active Post media deletion but releases discarded-only history", async () => {
		const { adminA, assetA, assetC } = await setup();
		const author = await createAuthor(
			adminA,
			SITE_A.siteUrl,
			"author-deletion",
			"author-deletion",
		);
		const draftOnly = await createPost(
			adminA,
			SITE_A.siteUrl,
			"draft-media",
			completePost(author.documentId, {
				slug: "draft-media",
				mainImage: {
					key: "hero",
					assetId: assetA.id,
					altText: "Draft hero",
				},
			}),
		);
		await expectError(
			adminA.mutation(api.mediaAssets.requestDeletion, {
				siteUrl: SITE_A.siteUrl,
				id: assetA.id,
			}),
			/in use by Post content/i,
		);
		await adminA.mutation(api.postContent.discardDraft, {
			documentId: draftOnly.documentId,
			draftRevisionId: draftOnly.revisionId,
		});
		await expect(
			adminA.mutation(api.mediaAssets.requestDeletion, {
				siteUrl: SITE_A.siteUrl,
				id: assetA.id,
			}),
		).resolves.toMatchObject({ status: "deleting" });

		const published = await createPost(
			adminA,
			SITE_A.siteUrl,
			"published-media",
			completePost(author.documentId, {
				slug: "published-media",
				mainImage: {
					key: "hero",
					assetId: assetC.id,
					altText: "Published hero",
				},
			}),
		);
		await publishPost(adminA, published.documentId, published.revisionId);
		await expectError(
			adminA.mutation(api.mediaAssets.requestDeletion, {
				siteUrl: SITE_A.siteUrl,
				id: assetC.id,
			}),
			/in use by Post content/i,
		);
	});

	test("keeps supporting drafts private and resolves republished identities dynamically", async () => {
		const { adminA } = await setup();
		const author = await createAuthor(
			adminA,
			SITE_A.siteUrl,
			"author-dynamic",
			"author-dynamic",
		);
		const category = await createCategory(
			adminA,
			SITE_A.siteUrl,
			"category-dynamic",
			"Original category",
			"category-dynamic",
		);
		const post = await createPost(
			adminA,
			SITE_A.siteUrl,
			"dynamic-supporting-content",
			completePost(author.documentId, {
				slug: "dynamic-supporting-content",
				seoTitle: "An intentional search title",
				seoDescription: "An intentional search description.",
				categories: [{ key: "category", documentId: category.documentId }],
			}),
		);
		await publishPost(adminA, post.documentId, post.revisionId);

		const authorDraft = await adminA.mutation(api.blogContent.saveDraft, {
			documentId: author.documentId,
			draft: {
				kind: "author",
				name: "Updated author",
				slug: "author-dynamic",
			},
		});
		const categoryDraft = await adminA.mutation(api.blogContent.saveDraft, {
			documentId: category.documentId,
			draft: {
				kind: "category",
				title: "Updated category",
				slug: "category-dynamic",
			},
		});
		const beforeRepublish = await adminA.query(
			api.postContent.getPublishedBySlug,
			{ siteUrl: SITE_A.siteUrl, slug: "dynamic-supporting-content" },
		);
		expect(beforeRepublish).toMatchObject({
			revisionId: post.revisionId,
			payload: {
				seoTitle: "An intentional search title",
				seoDescription: "An intentional search description.",
				author: { name: "Author author-dynamic" },
				categories: [{ title: "Original category" }],
			},
		});

		await adminA.mutation(api.blogContent.publish, {
			documentId: author.documentId,
			draftRevisionId: authorDraft.revisionId,
		});
		await adminA.mutation(api.blogContent.publish, {
			documentId: category.documentId,
			draftRevisionId: categoryDraft.revisionId,
		});
		const afterRepublish = await adminA.query(
			api.postContent.getPublishedBySlug,
			{ siteUrl: SITE_A.siteUrl, slug: "dynamic-supporting-content" },
		);
		expect(afterRepublish).toMatchObject({
			revisionId: post.revisionId,
			payload: {
				author: { name: "Updated author" },
				categories: [{ title: "Updated category" }],
			},
		});
	});

	test("fails closed when compact public-summary or ordered-row integrity is corrupted", async () => {
		const summarySetup = await setup();
		const summaryAuthor = await createAuthor(
			summarySetup.adminA,
			SITE_A.siteUrl,
			"author-summary-integrity",
			"author-summary-integrity",
		);
		const summaryPost = await createPost(
			summarySetup.adminA,
			SITE_A.siteUrl,
			"summary-integrity",
			completePost(summaryAuthor.documentId, { slug: "summary-integrity" }),
		);
		await publishPost(
			summarySetup.adminA,
			summaryPost.documentId,
			summaryPost.revisionId,
		);
		await summarySetup.t.run(async (ctx) => {
			const revision = await ctx.db.get(summaryPost.revisionId);
			if (
				!revision
				|| !("kind" in revision.payload)
				|| revision.payload.kind !== "post"
			) {
				throw new Error("Expected a Post revision");
			}
			await ctx.db.patch(revision._id, {
				payload: { ...revision.payload, title: "Corrupted title" },
			});
		});
		await expectError(
			summarySetup.adminA.query(api.postContent.listPublishedPage, {
				siteUrl: SITE_A.siteUrl,
				pageNumber: 1,
				limit: 12,
			}),
			/summary checksum mismatch/i,
		);

		const orderSetup = await setup();
		const orderAuthor = await createAuthor(
			orderSetup.adminA,
			SITE_A.siteUrl,
			"author-row-integrity",
			"author-row-integrity",
		);
		const ordered = await createPost(
			orderSetup.adminA,
			SITE_A.siteUrl,
			"row-integrity",
			completePost(orderAuthor.documentId, {
				slug: "row-integrity",
				body: {
					version: 1,
					blocks: [
						imageBlock("first", orderSetup.assetA.id),
						imageBlock("second", orderSetup.assetC.id),
					],
				},
			}),
		);
		await publishPost(orderSetup.adminA, ordered.documentId, ordered.revisionId);
		let authorReferenceId: Id<"contentReferences"> | undefined;
		await orderSetup.t.run(async (ctx) => {
			const authorReference = await ctx.db
				.query("contentReferences")
				.withIndex("by_fromRevisionId_and_field_and_order", (q) =>
					q.eq("fromRevisionId", ordered.revisionId).eq("field", "author"),
				)
				.unique();
			if (!authorReference) throw new Error("Expected an author reference");
			authorReferenceId = authorReference._id;
			await ctx.db.patch(authorReference._id, { referenceKey: "wrong" });
		});
		await expectError(
			orderSetup.adminA.query(api.postContent.listPublishedPage, {
				siteUrl: SITE_A.siteUrl,
				pageNumber: 1,
				limit: 12,
			}),
			/author reference key mismatch/i,
		);
		await orderSetup.t.run(async (ctx) => {
			if (!authorReferenceId) throw new Error("Expected an author reference ID");
			await ctx.db.patch(authorReferenceId, { referenceKey: "author" });
			const placements = await ctx.db
				.query("contentMediaPlacements")
				.withIndex("by_revisionId_and_role_and_order", (q) =>
					q.eq("revisionId", ordered.revisionId).eq("role", "body"),
				)
				.collect();
			if (placements.length !== 2) throw new Error("Expected two body images");
			await ctx.db.patch(placements[0]._id, { order: 1 });
			await ctx.db.patch(placements[1]._id, { order: 0 });
		});
		await expectError(
			orderSetup.adminA.query(api.postContent.getPublishedBySlug, {
				siteUrl: SITE_A.siteUrl,
				slug: "row-integrity",
			}),
			/body media order does not match image block order/i,
		);
	});

	test("keeps maximum-size Post list reads comfortably bounded", async () => {
		const { t, adminA } = await setup();
		const author = await createAuthor(
			adminA,
			SITE_A.siteUrl,
			"author-bounded-list",
			"author-bounded-list",
		);
		const technicalItems = Array.from({ length: 50 }, (_, index) => ({
			key: `item-${index}`,
			label: `Item ${index}`,
			details: "x".repeat(1_000),
		}));
		let maximumTechnicalRevisionId: Id<"contentRevisions"> | undefined;
		let maximumProjectRevisionId: Id<"contentRevisions"> | undefined;
		for (let index = 0; index < 100; index += 1) {
			const boundedFormat: Omit<Partial<PostDraft>, "kind"> =
				index === 0
					? {
						format: "technicalNote",
						presentation: "technical",
						equipment: technicalItems,
						materials: technicalItems.map((item) => ({
							...item,
							key: `material-${item.key}`,
						})),
					}
					: index === 1
						? {
							format: "projectStory",
							presentation: "caseStudy",
							brief: "b".repeat(5_000),
							approach: "a".repeat(5_000),
							outcome: "o".repeat(5_000),
							credits: "c".repeat(5_000),
						}
						: {};
			const created = await createPost(
				adminA,
				SITE_A.siteUrl,
				`bounded-${index}`,
				completePost(author.documentId, {
					title: `Bounded Post ${index}`,
					slug: `bounded-${index}`,
					...boundedFormat,
				}),
			);
			await publishPost(adminA, created.documentId, created.revisionId);
			if (index === 0) maximumTechnicalRevisionId = created.revisionId;
			if (index === 1) maximumProjectRevisionId = created.revisionId;
		}
		const payloadBytes = await t.run(async (ctx) => {
			if (!maximumTechnicalRevisionId || !maximumProjectRevisionId) {
				throw new Error("Expected maximum-size Post revisions");
			}
			const technical = await ctx.db.get(maximumTechnicalRevisionId);
			const project = await ctx.db.get(maximumProjectRevisionId);
			if (
				!technical
				|| !("kind" in technical.payload)
				|| technical.payload.kind !== "post"
				|| !project
				|| !("kind" in project.payload)
				|| project.payload.kind !== "post"
			) throw new Error("Expected Post revision payloads");
			if (
				"equipment" in technical.payload
				|| "materials" in technical.payload
			) throw new Error("Technical item arrays leaked into a revision payload");
			return {
				technical: new TextEncoder().encode(JSON.stringify(technical.payload)).length,
				project: new TextEncoder().encode(JSON.stringify(project.payload)).length,
			};
		});
		expect(Math.max(payloadBytes.technical, payloadBytes.project) * 200).toBeLessThan(
			8_000_000,
		);
		expect((await adminA.query(api.postContent.listPublishedPage, {
			siteUrl: SITE_A.siteUrl,
			pageNumber: 1,
			limit: 12,
		})).posts).toHaveLength(12);
		await expect(
			adminA.query(api.postContent.listForEditor, {
				siteUrl: SITE_A.siteUrl,
			}),
		).resolves.toHaveLength(100);
	}, 15_000);

	test("releases media after more than 500 placements become historical", async () => {
		const { adminA, assetA } = await setup();
		const author = await createAuthor(
			adminA,
			SITE_A.siteUrl,
			"author-deep-history",
			"author-deep-history",
		);
		const imageBlocks = Array.from({ length: 100 }, (_, index) =>
			imageBlock(`history-${index}`, assetA.id),
		);
		let current = await createPost(
			adminA,
			SITE_A.siteUrl,
			"deep-media-history",
			completePost(author.documentId, {
				slug: "deep-media-history",
				mainImage: {
					key: "hero",
					assetId: assetA.id,
					altText: "Historical hero",
				},
				body: { version: 1, blocks: imageBlocks },
			}),
		);
		// Only a published version is copied by the next save, so publish each one.
		for (let index = 1; index <= 5; index += 1) {
			await publishPost(adminA, current.documentId, current.revisionId);
			current = await savePost(
				adminA,
				current.documentId,
				completePost(author.documentId, {
					slug: "deep-media-history",
					summary: `Historical revision ${index}.`,
					mainImage: {
						key: "hero",
						assetId: assetA.id,
						altText: "Historical hero",
					},
					body: { version: 1, blocks: imageBlocks },
				}),
			);
		}
		await adminA.mutation(api.postContent.discardDraft, {
			documentId: current.documentId,
			draftRevisionId: current.revisionId,
		});
		await adminA.mutation(api.postContent.unpublish, { documentId: current.documentId });
		await expect(
			adminA.mutation(api.mediaAssets.requestDeletion, {
				siteUrl: SITE_A.siteUrl,
				id: assetA.id,
			}),
		).resolves.toMatchObject({ status: "deleting" });
	});
});

describe("saving changes to a Post draft in place", () => {
	const CONFLICT = "Post draft conflict: reload before saving or publishing";
	const SLUG = "canal";
	type Saved = { documentId: Id<"contentDocuments">; revisionId: Id<"contentRevisions"> };

	/** A saved, unpublished Post with text, a photo in the body, a cover photo, and a category. */
	async function openPost() {
		const tenants = await setup();
		const { adminA, assetA } = tenants;
		const author = await createAuthor(adminA, SITE_A.siteUrl, "author", "author");
		const category = await createCategory(adminA, SITE_A.siteUrl, "water", "Water", "water");
		const draft = completePost(author.documentId, {
			title: "Canal",
			slug: SLUG,
			categories: [{ key: "water", documentId: category.documentId }],
			mainImage: { key: "main", assetId: assetA.id, altText: "Canal at dusk" },
			body: {
				version: 1,
				blocks: [paragraph("one", "First."), imageBlock("photo", assetA.id), paragraph("two", "Second.")],
			},
		});
		const saved = await createPost(adminA, SITE_A.siteUrl, "canal", draft);
		return { ...tenants, draft, saved };
	}
	type Post = Awaited<ReturnType<typeof openPost>>;

	const save = ({ adminA }: Post, from: Saved, draft: PostDraft) =>
		savePost(adminA, from.documentId, draft, from.revisionId);
	const withBlocks = (draft: PostDraft, blocks: PostDraft["body"]["blocks"]): PostDraft =>
		({ ...draft, body: { version: 1, blocks } });

	/** Every stored row of one Post, grouped by table. */
	function rows({ t }: Post, { documentId }: Saved) {
		return t.run(async (ctx) => ({
			revisions: await ctx.db.query("contentRevisions")
				.withIndex("by_documentId_and_createdAt", (q) => q.eq("documentId", documentId)).take(50),
			blocks: await ctx.db.query("contentBlocks")
				.withIndex("by_documentId_and_revisionId", (q) => q.eq("documentId", documentId)).take(1_000),
			media: await ctx.db.query("contentMediaPlacements")
				.withIndex("by_documentId_and_revisionId", (q) => q.eq("documentId", documentId)).take(500),
			technicalItems: await ctx.db.query("contentPostTechnicalItems")
				.withIndex("by_documentId_and_revisionId", (q) => q.eq("documentId", documentId)).take(500),
			references: await ctx.db.query("contentReferences")
				.withIndex("by_fromDocumentId_and_fromRevisionId", (q) => q.eq("fromDocumentId", documentId)).take(500),
		}));
	}

	/** The exact stored rows of whatever version is published now. */
	async function publishedRows(post: Post) {
		const id = (await post.t.run((ctx) => ctx.db.get(post.saved.documentId)))?.publishedRevisionId;
		const all = await rows(post, post.saved);
		return {
			revision: all.revisions.find((row) => row._id === id),
			children: [
				...[...all.blocks, ...all.media, ...all.technicalItems].filter((row) => row.revisionId === id),
				...all.references.filter((row) => row.fromRevisionId === id),
			],
		};
	}

	test("rewrites only the edited paragraph and leaves nothing behind", async () => {
		const post = await openPost();
		const before = await rows(post, post.saved);
		const ids = new Set([post.saved.revisionId]);
		let { saved, draft } = post;
		for (const text of ["D", "Du", "Dusk."]) {
			draft = withBlocks(draft, [paragraph("one", text), ...draft.body.blocks.slice(1)]);
			saved = await save(post, saved, draft);
			ids.add(saved.revisionId);
		}
		expect(ids.size).toBe(4);
		const after = await rows(post, saved);
		expect(after.revisions).toHaveLength(1);
		expect(after).toEqual({
			...before,
			revisions: after.revisions,
			blocks: [{ ...before.blocks[0], block: paragraph("one", "Dusk.") }, ...before.blocks.slice(1)],
		});
	});

	test("stores the same rows as a new copy after splitting, merging, moving and replacing blocks", async () => {
		const post = await openPost();
		const { adminA, assetC, draft } = post;
		const [one, photo, two] = draft.body.blocks;
		const pasted = Array.from({ length: 200 }, (_, index) => paragraph(`pasted-${index}`, `Line ${index}`));
		const item = (key: string, label: string) => ({ key, label });
		const edits: PostDraft[] = [
			withBlocks(draft, [paragraph("one", "Fir"), paragraph("split", "st."), photo, two]),
			withBlocks(draft, [paragraph("one", "First. Second."), photo]),
			withBlocks(draft, [two, photo, one]),
			withBlocks(draft, [one, ...pasted, photo, two]),
			withBlocks(draft, [one, imageBlock("added", assetC.id), photo, two]),
			withBlocks(draft, [one, photo, imageBlock("added", assetC.id, "New words")]),
			withBlocks(draft, [one, imageBlock("photo", assetC.id), two]),
			withBlocks(draft, [{ ...paragraph("one", "Now a quote."), type: "quote" }, imageBlock("two", assetC.id)]),
			{ ...draft, mainImage: { key: "main", assetId: assetC.id, altText: "Another cover" } },
			{ ...draft, mainImage: { key: "cover", assetId: assetC.id, altText: "Renamed cover", caption: "Dusk" } },
			{ ...draft, mainImage: undefined, categories: [] },
			{ ...draft, equipment: [item("a", "Camera"), item("b", "Tripod")], materials: [item("a", "Paper")] },
			{ ...draft, equipment: [item("b", "Tripod"), { key: "a", details: "Borrowed" }], materials: [] },
			withBlocks(draft, []),
			draft,
		];
		const content = async (from: Saved) => {
			const { blocks, media, technicalItems, references } = await rows(post, from);
			const plain = (list: Record<string, unknown>[], group: string) => list
				.map(({ _id, _creationTime, documentId, revisionId, fromDocumentId, fromRevisionId, ...row }) => row)
				.sort((a, b) => `${a[group]}`.localeCompare(`${b[group]}`) || Number(a.order) - Number(b.order));
			return [plain(blocks, ""), plain(media, "role"), plain(technicalItems, "field"), plain(references, "field")];
		};
		let { saved } = post;
		for (const [index, edit] of edits.entries()) {
			saved = await save(post, saved, edit);
			const copy = await createPost(adminA, SITE_A.siteUrl, `copy-${index}`, { ...edit, slug: undefined });
			expect(await content(saved)).toEqual(await content(copy));
			const state = await adminA.query(api.postContent.getEditorState, { documentId: saved.documentId });
			expect(state.draft).toMatchObject({ revisionId: saved.revisionId, draft: { body: edit.body } });
		}
		expect((await rows(post, saved)).revisions).toHaveLength(1);
	});

	test("refuses a stale save, publish or discard even after the text returns to what it was", async () => {
		const post = await openPost();
		const { adminA, draft, saved: first } = post;
		const second = await save(post, first, { ...draft, title: "Other" });
		const third = await save(post, second, draft);
		expect(new Set([first.revisionId, second.revisionId, third.revisionId]).size).toBe(3);
		for (const { documentId, revisionId } of [first, second]) {
			await expect(save(post, { documentId, revisionId }, { ...draft, title: "Stale tab" }))
				.rejects.toThrow(CONFLICT);
			await expect(publishPost(adminA, documentId, revisionId)).rejects.toThrow(CONFLICT);
			await expect(adminA.mutation(api.postContent.discardDraft, { documentId, draftRevisionId: revisionId }))
				.rejects.toThrow(CONFLICT);
		}
		await expect(savePost(adminA, first.documentId, { ...draft, title: "No version" }))
			.rejects.toThrow(CONFLICT);
	});

	test("never changes a published version while editing, unpublishing, or publishing the next one", async () => {
		const post = await openPost();
		const { t, adminA, assetC, draft, saved } = post;
		const readPublic = (slug = SLUG) => t.query(api.postContent.getPublishedBySlug, {
			siteUrl: SITE_A.siteUrl,
			slug,
		});
		// The published row has already been edited in place, so its row id and public id differ.
		let latest = await save(post, saved, { ...draft, title: "First release" });
		await publishPost(adminA, latest.documentId, latest.revisionId);
		const release = await publishedRows(post);
		const live = await readPublic();
		expect(live).toMatchObject({ revisionId: latest.revisionId, payload: { title: "First release" } });

		const [one, photo, two] = draft.body.blocks;
		latest = await savePost(adminA, latest.documentId, { ...draft, title: "Second release" });
		for (const next of [
			withBlocks(draft, [paragraph("one", "Rewritten."), photo, two]),
			withBlocks(draft, [two, photo, one]),
			withBlocks(draft, [two]),
			{ ...draft, categories: [], mainImage: { key: "main", assetId: assetC.id, altText: "New cover" } },
			{ ...draft, title: "Second release", slug: "canal-at-dusk" },
		]) {
			latest = await save(post, latest, next);
			expect(await publishedRows(post)).toEqual(release);
			expect(await readPublic()).toEqual(live);
		}
		// One published copy and one draft copy, however many times it was saved.
		expect((await rows(post, saved)).revisions).toHaveLength(2);

		await adminA.mutation(api.postContent.publish, {
			documentId: latest.documentId,
			draftRevisionId: latest.revisionId,
			publishedSlugChange: { fromSlug: SLUG, toSlug: "canal-at-dusk" },
		});
		expect(await readPublic("canal-at-dusk")).toMatchObject({
			revisionId: latest.revisionId,
			payload: { title: "Second release" },
		});
		const all = await rows(post, saved);
		expect(all.revisions).toContainEqual(release.revision);
		const stored = [...all.blocks, ...all.media, ...all.references];
		for (const row of release.children) expect(stored).toContainEqual(row);

		const secondRelease = await publishedRows(post);
		await adminA.mutation(api.postContent.unpublish, { documentId: saved.documentId });
		latest = await savePost(adminA, saved.documentId, { ...draft, title: "Edited while hidden" });
		await save(post, latest, { ...draft, title: "Edited again" });
		expect((await rows(post, saved)).revisions).toContainEqual(secondRelease.revision);
	});

	test("reports unpublished changes and a repeated publish the same way for a reused draft", async () => {
		const post = await openPost();
		const { t, adminA, draft } = post;
		const edited = await save(post, post.saved, { ...draft, title: "Ready" });
		const ids = async () => {
			const state = await adminA.query(api.postContent.getEditorState, { documentId: edited.documentId });
			const [listed] = await adminA.query(api.postContent.listForEditor, { siteUrl: SITE_A.siteUrl });
			expect([listed.draft?.revisionId, listed.published?.revisionId]).toEqual([
				state.draft?.revisionId,
				state.published?.revisionId,
			]);
			return [state.draft?.revisionId, state.published?.revisionId];
		};
		expect(await ids()).toEqual([edited.revisionId, undefined]);
		expect(await createPost(adminA, SITE_A.siteUrl, "canal", { ...draft, title: "Ready" })).toEqual(edited);
		expect(await publishPost(adminA, edited.documentId, edited.revisionId)).toEqual(edited);
		expect(await publishPost(adminA, edited.documentId, edited.revisionId)).toEqual(edited);
		expect(await ids()).toEqual([undefined, edited.revisionId]);
		const page = await t.query(api.postContent.listPublishedPage, {
			siteUrl: SITE_A.siteUrl,
			pageNumber: 1,
			limit: 12,
		});
		expect(page.posts.map((listed) => listed.revisionId)).toEqual([edited.revisionId]);
		const next = await savePost(adminA, edited.documentId, { ...draft, title: "More" });
		expect(await ids()).toEqual([next.revisionId, edited.revisionId]);
	});

	test("keeps a discarded draft untouched and accepts a repeated discard", async () => {
		const post = await openPost();
		const { adminA, adminB, draft, saved } = post;
		const edited = await save(post, saved, { ...draft, title: "Changed my mind" });
		const discard = (admin: Admin, draftRevisionId: Id<"contentRevisions">) =>
			admin.mutation(api.postContent.discardDraft, { documentId: saved.documentId, draftRevisionId });
		const kept = await rows(post, saved);
		expect(await discard(adminA, edited.revisionId)).toBeNull();
		// The same request again, and one from a tab that still had the earlier version.
		expect(await discard(adminA, edited.revisionId)).toBeNull();
		expect(await discard(adminA, saved.revisionId)).toBeNull();
		await expectError(discard(adminB, edited.revisionId), /not authorized/i);
		const restarted = await savePost(adminA, saved.documentId, { ...draft, title: "Start again" });
		await save(post, restarted, { ...draft, title: "Start again, better" });
		const after = await rows(post, saved);
		expect(after.revisions).toHaveLength(2);
		expect(after.revisions).toContainEqual(kept.revisions[0]);
		for (const row of kept.blocks) expect(after.blocks).toContainEqual(row);
	});

	test("exports the draft in display order, beside the untouched published version", async () => {
		const post = await openPost();
		const { adminA, assetC, draft, saved } = post;
		const [one, photo, two] = draft.body.blocks;
		await publishPost(adminA, saved.documentId, saved.revisionId);
		const copied = await savePost(adminA, saved.documentId, { ...draft, title: "Reordering" });
		const reordered = await save(
			post,
			copied,
			withBlocks(draft, [two, imageBlock("added", assetC.id), photo, one]),
		);
		let cursor: string | null = null;
		let exported: unknown;
		do {
			const result: { page: { id: string }[]; continueCursor: string; isDone: boolean } =
				await adminA.query(api.contentExport.page, {
					siteUrl: SITE_A.siteUrl,
					family: "content",
					paginationOpts: { numItems: 1, cursor },
				});
			exported ??= result.page.find((document) => document.id === saved.documentId);
			cursor = result.isDone ? null : result.continueCursor;
		} while (cursor);
		expect(exported).toMatchObject({
			revisions: [
				{
					id: reordered.revisionId,
					states: ["draft"],
					blocks: [{ blockKey: "two" }, { blockKey: "added" }, { blockKey: "photo" }, { blockKey: "one" }],
					media: [{ placementKey: "added" }, { placementKey: "photo" }, { placementKey: "main" }],
				},
				{
					id: saved.revisionId,
					states: ["published"],
					blocks: [{ blockKey: "one" }, { blockKey: "photo" }, { blockKey: "two" }],
					media: [{ placementKey: "photo" }, { placementKey: "main" }],
				},
			],
		});
	});

	test("protects photos the draft uses and frees the ones it no longer does", async () => {
		const post = await openPost();
		const { adminA, assetC, draft, saved } = post;
		const added = withBlocks(draft, [...draft.body.blocks, imageBlock("added", assetC.id)]);
		const removePhoto = () => adminA.mutation(api.mediaAssets.requestDeletion, {
			siteUrl: SITE_A.siteUrl,
			id: assetC.id,
		});
		const using = await save(post, saved, added);
		await expect(removePhoto()).rejects.toThrow("Media asset is in use by Post content");
		const without = await save(post, using, draft);
		await expect(removePhoto()).resolves.toMatchObject({ status: "deleting" });
		await expect(save(post, without, added)).rejects.toThrow("ready media assets");
	});

	test.each([
		["written before in-place saving", { latestSaveId: undefined }],
		["imported from the previous system", { source: "sanityImport" as const }],
	])("copies a draft %s instead of changing it", async (_label, original) => {
		const post = await openPost();
		const { t, draft, saved } = post;
		await t.run((ctx) => ctx.db.patch(saved.revisionId, original));
		const before = await rows(post, saved);
		const copied = await save(post, saved, { ...draft, title: "First save" });
		await save(post, copied, withBlocks(draft, [paragraph("one", "Second save.")]));
		const after = await rows(post, saved);
		expect(after.revisions).toHaveLength(2);
		expect(after.revisions).toContainEqual(before.revisions[0]);
		expect(after.blocks).toHaveLength(before.blocks.length + 1);
		for (const row of before.blocks) expect(after.blocks).toContainEqual(row);
	});

	test("permanently deletes a long Post that was saved many times", async () => {
		const post = await openPost();
		const { adminA, draft } = post;
		const blocks = Array.from({ length: 40 }, (_, index) => paragraph(`p${index}`, `Paragraph ${index}`));
		let { saved } = post;
		for (let index = 0; index < 40; index += 1) {
			saved = await save(post, saved, withBlocks(draft, [paragraph("typed", `Edit ${index}`), ...blocks]));
		}
		const { archivedAt } = await adminA.mutation(api.postContent.archive, { documentId: saved.documentId });
		if (!archivedAt) throw new Error("Post was not archived");
		await adminA.mutation(api.contentCleanup.purgeArchived, {
			documentId: saved.documentId,
			expectedUpdatedAt: archivedAt,
		});
		expect(await rows(post, saved)).toEqual({
			revisions: [],
			blocks: [],
			media: [],
			technicalItems: [],
			references: [],
		});
	});
});
