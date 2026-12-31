import { resolveGalleryDisplayImages } from "@jessepomeroy/gallery-delivery/display-images";
import { galleryOriginalDownloadUrl } from "@jessepomeroy/gallery-delivery/download-urls";
import {
	iterateGalleryImagePages,
	mergeGalleryImagePages,
} from "@jessepomeroy/gallery-delivery/image-pages";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { onDestroy, tick, untrack } from "svelte";
import type { api } from "$convex/api";
import type { Id } from "$convex/dataModel";
import type { PageData } from "./$types";

type PageArgs = FunctionArgs<typeof api.galleries.getImagesPage>;
type ImagePage = FunctionReturnType<typeof api.galleries.getImagesPage>;
export type ImageSelection = NonNullable<PageArgs["selection"]>;

const PAGE_SIZE = 48;
/** Pages loaded ahead between presses of the button, so the page footer can always be reached. */
const MAX_PAGES_AHEAD = 10;
/** Requests made to return someone to their place. Beyond that they get the last photos loaded and the button. */
const MAX_REQUESTS_TO_RETURN = 10;
/** Photos added to the page at once when returning; more would freeze an old phone. */
const MAX_ADDED_AT_ONCE = 240;

export function displayPageImages(
	source: PageData,
	rows: ImagePage["page"],
	previews: ImagePage["previewSources"] = [],
) {
	return resolveGalleryDisplayImages(
		rows.map((image) => ({
			...image,
			downloadUrl: source.gallery.downloadEnabled
				? galleryOriginalDownloadUrl(
						source.workerUrl,
						image.r2Key,
						source.token,
						source.accessGrant,
					)
				: null,
		})),
		source.workerUrl,
		{ token: source.token, accessGrant: source.accessGrant },
		previews,
	);
}

export function createGalleryCollection(
	getSnapshot: () => PageData,
	queryPage: (args: PageArgs) => Promise<ImagePage>,
) {
	const initial = untrack(getSnapshot);
	let images = $state.raw(initial.images);
	let nextCursor = $state(initial.imagePage?.cursor ?? null);
	let pageDone = $state(initial.imagePage?.isDone ?? true);
	let knownCount = $state(initial.gallery.imageCount);
	let loading = $state(false);
	let error = $state("");
	let visibleCount = $state(PAGE_SIZE);
	let selectedIds = $state.raw(new Set<Id<"galleryImages">>());
	let entireGallery = $state(false);
	let announceCount = $state(true);
	let pagesAhead = MAX_PAGES_AHEAD;
	let largePagesFit = true;
	let request: Promise<boolean> | null = null;
	let epoch = 0;
	let disposed = false;
	const totalCount = $derived(getSnapshot().imagePage ? knownCount : images.length);
	const selectedCount = $derived(
		entireGallery ? Math.max(0, totalCount - selectedIds.size) : selectedIds.size,
	);

	$effect(() => {
		const source = getSnapshot();
		epoch++;
		images = source.images;
		nextCursor = source.imagePage?.cursor ?? null;
		pageDone = source.imagePage?.isDone ?? true;
		knownCount = source.gallery.imageCount;
		loading = false;
		error = "";
		visibleCount = PAGE_SIZE;
		selectedIds = new Set();
		entireGallery = false;
		pagesAhead = MAX_PAGES_AHEAD;
		largePagesFit = true;
		request = null;
	});
	onDestroy(() => {
		disposed = true;
		epoch++;
	});

	function isCurrent(source: PageData, current: number) {
		return !disposed && current === epoch && source === getSnapshot();
	}

	function queryImages(source: PageData, cursor: string | null, selection?: ImageSelection) {
		return queryPage({
			galleryId: source.gallery._id,
			token: source.token,
			accessGrant: source.accessGrant || undefined,
			cursor,
			selection,
		});
	}

	/** A `large` page is the one downloads are planned with: about ten times as many photos in one request. */
	async function requestNextPage(large = false): Promise<boolean> {
		const source = getSnapshot();
		const current = epoch;
		try {
			const result = await queryImages(
				source,
				nextCursor,
				large ? { kind: "all", excludedIds: [] } : undefined,
			);
			if (!isCurrent(source, current)) return false;
			if (!result.isDone && result.continueCursor === nextCursor) {
				throw new Error("Cursor did not advance");
			}
			const added = displayPageImages(source, result.page, large ? images : result.previewSources);
			// Only an ordinary page looks through the whole gallery for the photo that goes with a RAW file.
			if (large && added.some((image) => !image.canPreview)) {
				largePagesFit = false;
				return requestNextPage();
			}
			images = mergeGalleryImagePages(images, added, (image) => image._id);
			knownCount = result.totalCount;
			nextCursor = result.continueCursor;
			pageDone = result.isDone;
			return true;
		} catch {
			// Only the button retries a failed page.
			if (isCurrent(source, current)) pagesAhead = 0;
			return false;
		}
	}

	/** Everyone who needs the next page shares one request. */
	async function fetchNextPage(large = false) {
		request ??= requestNextPage(large && largePagesFit && getSnapshot().gallery.downloadEnabled);
		const pending = request;
		const loaded = await pending;
		if (request === pending) request = null;
		return loaded;
	}

	/** Loads a page someone is waiting for, and tells them if it fails. */
	async function loadNextPage() {
		if (pageDone || loading || disposed) return;
		const source = getSnapshot();
		const current = epoch;
		loading = true;
		error = "";
		const loaded = await fetchNextPage();
		if (!isCurrent(source, current)) return;
		loading = false;
		if (!loaded) error = "Couldn't load more files. Please try again.";
	}

	return {
		get images(): Readonly<PageData["images"]> {
			return images;
		},
		get visibleCount() {
			return visibleCount;
		},
		get totalCount() {
			return totalCount;
		},
		get hasMore() {
			return !pageDone;
		},
		get loading() {
			return loading;
		},
		get error() {
			return error;
		},
		/** False while pages arrive unasked, so a screen reader is not interrupted. */
		get announceCount() {
			return announceCount;
		},
		get selectedCount() {
			return selectedCount;
		},
		get allSelected() {
			return totalCount > 0 && selectedCount === totalCount;
		},
		get selection(): ImageSelection {
			const ids = [...selectedIds];
			return entireGallery ? { kind: "all", excludedIds: ids } : { kind: "selected", ids };
		},
		isSelected(id: Id<"galleryImages">) {
			return entireGallery ? !selectedIds.has(id) : selectedIds.has(id);
		},
		toggleSelection(id: Id<"galleryImages">) {
			const next = new Set(selectedIds);
			if (next.has(id)) next.delete(id);
			else next.add(id);
			selectedIds = next;
		},
		selectAll() {
			entireGallery = true;
			selectedIds = new Set();
		},
		clearSelection() {
			entireGallery = false;
			selectedIds = new Set();
		},
		async revealMore(focusImage?: (id: Id<"galleryImages">) => void) {
			const source = getSnapshot();
			const current = epoch;
			const firstNewIndex = visibleCount;
			announceCount = true;
			if (visibleCount >= images.length && !pageDone) await loadNextPage();
			if (!isCurrent(source, current)) return;
			visibleCount = Math.min(images.length, visibleCount + PAGE_SIZE);
			if (firstNewIndex < visibleCount) pagesAhead = MAX_PAGES_AHEAD;
			await tick();
			if (isCurrent(source, current) && firstNewIndex < visibleCount) {
				focusImage?.(images[firstNewIndex]._id);
			}
		},
		/**
		 * Shows the next page before the visitor asks, if `canShow` still allows it once the page
		 * is here. Resolves to whether the page is worth trying again; otherwise the button takes over.
		 */
		async revealAhead(canShow: () => boolean) {
			if (pagesAhead === 0 || disposed) return false;
			if (!canShow()) return true;
			const source = getSnapshot();
			const current = epoch;
			const shown = visibleCount;
			if (shown >= images.length && !pageDone) await fetchNextPage();
			if (!isCurrent(source, current) || visibleCount !== shown || shown >= images.length)
				return false;
			if (!canShow()) return true;
			pagesAhead--;
			announceCount = false;
			visibleCount = Math.min(images.length, shown + PAGE_SIZE);
			return false;
		},
		restoreSelection(selection: ImageSelection) {
			entireGallery = selection.kind === "all";
			if (selection.kind === "all") selectedIds = new Set(selection.excludedIds);
			else if (selection.kind === "selected") selectedIds = new Set(selection.ids);
		},
		/** Photos can be deleted while someone is away: those are no longer selected or excluded. */
		async forgetDeletedSelection() {
			const source = getSnapshot();
			const current = epoch;
			const loaded = new Set(images.map((image) => image._id));
			const missing = new Set([...selectedIds].filter((id) => !loaded.has(id)));
			if (disposed || missing.size === 0) return;
			const selection: ImageSelection = { kind: "selected", ids: [...missing] };
			try {
				if (!pageDone) {
					for await (const { page } of iterateGalleryImagePages((cursor) =>
						queryImages(source, cursor, selection),
					)) {
						for (const image of page) missing.delete(image._id);
					}
				}
			} catch {
				// Unknown is not deleted. Downloads look every photo up again anyway.
				return;
			}
			if (isCurrent(source, current) && missing.size > 0) {
				selectedIds = new Set([...selectedIds].filter((id) => !missing.has(id)));
			}
		},
		/**
		 * Goes back to the photo a returning visitor was at, or to the one now in its position if it
		 * was deleted, and loads what comes before it. `show` scrolls to a photo and tells whether it
		 * got there; it cannot while too few photos follow. Stops as soon as the visitor uses the page.
		 */
		async returnTo(
			photo: { id: Id<"galleryImages">; index: number },
			show: (index: number) => boolean,
			visitor: { isActive: () => boolean; isPressing: () => boolean },
		) {
			const source = getSnapshot();
			const current = epoch;
			const mayGoOn = () => isCurrent(source, current) && !visitor.isActive();
			for (let requests = 0, loaded = true; mayGoOn(); requests++) {
				const found = images.findIndex((image) => image._id === photo.id);
				const index = found < 0 ? photo.index : found;
				const isLast =
					!loaded ||
					pageDone ||
					requests === MAX_REQUESTS_TO_RETURN ||
					images.length >= index + PAGE_SIZE;
				if (index < images.length || isLast) {
					const target = Math.min(index, images.length - 1);
					const needed = Math.min(images.length, target + PAGE_SIZE);
					announceCount = false;
					while (visibleCount < needed) {
						// The browser draws and answers taps between the steps.
						await new Promise((resolve) => setTimeout(resolve));
						if (!mayGoOn()) return;
						visibleCount = Math.min(needed, visibleCount + MAX_ADDED_AT_ONCE);
					}
					await tick();
					while (mayGoOn() && visitor.isPressing())
						await new Promise((resolve) => setTimeout(resolve, 50));
					if (!mayGoOn() || show(target) || isLast) return;
				}
				// Four short requests are as quick as one large one, and lighter.
				loaded = await fetchNextPage(index - images.length >= 4 * PAGE_SIZE);
			}
		},
		async ensureIndex(index: number) {
			const source = getSnapshot();
			const current = epoch;
			if (index >= images.length && !pageDone) await loadNextPage();
			return isCurrent(source, current) ? (images[index] ?? null) : null;
		},
	};
}
