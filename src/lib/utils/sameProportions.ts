type Size = { width: number; height: number };

/**
 * Whether a file on the page is a smaller copy of the whole photo and not a crop of it.
 *
 * Both the file and the size the browser reports for it are in whole pixels, and browsers round
 * that size down. A 1600 x 1067 photo is reported as 90 x 59 in a 90px slot, not 90 x 60.02.
 */
export function sameProportions(file: Size, photo: Size) {
	return Math.abs(file.height - (file.width * photo.height) / photo.width) <= 2;
}
