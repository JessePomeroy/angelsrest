import { sameProportions } from "$lib/utils/sameProportions";

// The shop list notes the picture a visitor taps, and the product page shows that same file until
// its large one is ready. A product opened any other way has none, so nothing extra is downloaded.
// Addresses and sizes only: holding the element would keep the whole closed shop list in memory.
let tapped: { src: string; width: number; height: number } | undefined;

export function rememberTappedPicture(picture: HTMLImageElement | null) {
	tapped =
		picture?.complete && picture.naturalWidth
			? { src: picture.currentSrc, width: picture.naturalWidth, height: picture.naturalHeight }
			: undefined;
}

/** The tapped file, if it is a smaller copy of `image` with the same proportions. */
export function tappedPictureOf(image: { thumbnail: string; width?: number; height?: number }) {
	if (!tapped || !image.width || !image.height) return;
	// Every size of a photo is in one folder.
	if (!tapped.src.startsWith(image.thumbnail.slice(0, image.thumbnail.lastIndexOf("/") + 1)))
		return;
	const { width, height } = image;
	return sameProportions(tapped, { width, height }) ? tapped.src : undefined;
}
