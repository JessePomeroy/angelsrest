import type { Id } from "$convex/dataModel";
import type { ImageSelection } from "./collection.svelte";

/** The first photo on screen. */
export interface PhotoPlace {
	id: Id<"galleryImages">;
	index: number;
	/** From the top of the screen to the top of the photo. */
	top: number;
}

/**
 * How someone left the gallery. SvelteKit keeps it with the page in the tab's history, in
 * sessionStorage, where it stays readable until the tab closes, also once access to the gallery has
 * ended. So never add the link's token, the access grant, a photo's address or a file name.
 */
export interface GalleryPlace {
	view: "grid" | "list";
	selection: ImageSelection;
	/** Null above the photos, where the scroll position SvelteKit restores is enough. */
	photo: PhotoPlace | null;
}

export function findPhotoPlace(
	cells: Element[],
	images: ReadonlyArray<{ _id: Id<"galleryImages"> }>,
): PhotoPlace | null {
	const onScreen = cells.findIndex((cell) => cell.getBoundingClientRect().bottom > 0);
	const index = onScreen < 0 ? cells.length - 1 : onScreen;
	if (index < 0) return null;
	const { top } = cells[index].getBoundingClientRect();
	return index === 0 && top >= 0 ? null : { id: images[index]._id, index, top };
}

/** Scrolls a photo to its place, and tells whether it got there. */
export function scrollToPlace(cell: Element, place: PhotoPlace) {
	const box = cell.getBoundingClientRect();
	// Photos are smaller on a phone that was turned meanwhile: keep the photo itself on screen.
	const top = place.top > -box.height ? place.top : 0;
	window.scrollBy({ top: box.top - top, behavior: "instant" });
	return Math.abs(cell.getBoundingClientRect().top - top) < 2;
}

/**
 * Notices when the visitor starts using the page, so that it never moves under their hands.
 *
 * Only a scroll up counts. The way down ends where the photos loaded so far end, which is where a
 * returning visitor waits, and browsers move the page down by themselves when it grows.
 */
export function watchVisitor() {
	const watching = new AbortController();
	let active = false;
	let isPressing = false;
	let lowest = window.scrollY;
	const begin = () => {
		active = true;
	};
	const onScroll = () => {
		lowest = Math.max(lowest, window.scrollY);
		// An appearing address bar or a late font moves the page a little too.
		if (lowest - window.scrollY > window.innerHeight / 8) begin();
	};
	const options = { capture: true, passive: true, signal: watching.signal };
	window.addEventListener(
		"pointerdown",
		() => {
			isPressing = true;
		},
		options,
	);
	// Scrolling with a finger cancels the press right away.
	for (const end of ["pointerup", "pointercancel"])
		window.addEventListener(
			end,
			() => {
				isPressing = false;
			},
			options,
		);
	window.addEventListener("click", begin, options);
	window.addEventListener("focusin", begin, options);
	window.addEventListener("scroll", onScroll, options);
	return {
		isActive() {
			onScroll();
			return active || isPressing;
		},
		/** The page scrolled itself. */
		pageMoved() {
			lowest = window.scrollY;
		},
		stop: () => watching.abort(),
	};
}

/** How long people take to notice that the page has moved. */
const NOTICE_MS = 300;

/**
 * Ignores a tap on the photos that was made for what was there before the page moved: a slow phone
 * handles it afterwards, and it would open or select whichever photo came to lie under the finger.
 */
export function ignoreEarlierTaps(photos: Element) {
	const ignoring = new AbortController();
	let noticedAt = Number.POSITIVE_INFINITY;
	let isEarlier = false;
	const options = { capture: true, signal: ignoring.signal };
	photos.addEventListener(
		"pointerdown",
		({ timeStamp }) => {
			isEarlier = timeStamp < noticedAt;
			if (!isEarlier) ignoring.abort();
		},
		options,
	);
	photos.addEventListener(
		"click",
		(event) => {
			if (!isEarlier) return;
			isEarlier = false;
			event.preventDefault();
			event.stopImmediatePropagation();
		},
		options,
	);
	// The timeout runs once the moved page has been drawn.
	requestAnimationFrame(() =>
		setTimeout(() => {
			noticedAt = performance.now() + NOTICE_MS;
		}),
	);
	return () => ignoring.abort();
}
