<script lang="ts">
import { untrack } from "svelte";
import { SvelteSet } from "svelte/reactivity";
import { ChevronLeftIcon, ChevronRightIcon, XIcon } from "@lucide/svelte";
import { trapFocus } from "$lib/utils/focusTrap";
import { openModal } from "$lib/utils/openModal";
import { sameProportions } from "$lib/utils/sameProportions";

interface GalleryImage {
	full?: string;
	url?: string;
	alt?: string;
	width?: number;
	height?: number;
	fullWidth?: number;
	fullHeight?: number;
	srcset?: string;
}

let {
	images = [],
	currentIndex = 0,
	onClose,
	pagePicture,
}: {
	images: GalleryImage[];
	currentIndex: number;
	onClose: () => void;
	/** The page's own picture of a photo. Shown while the large file loads. */
	pagePicture?: (index: number) => HTMLImageElement | undefined;
} = $props();

// Track a local offset from the currentIndex prop rather than mirroring it
// via $effect (the prop-to-state anti-pattern). When the parent opens the
// modal on a new image, currentIndex changes; internal next()/prev() bump
// `offset`, and the rendered index is derived from both.
let offset = $state(0);
let index = $derived(
	images.length ? ((currentIndex + offset) % images.length + images.length) % images.length : 0,
);

let offsetX = $state(0);
let isDragging = $state(false);
let startX = 0;

function getImageUrl(img: GalleryImage | undefined) {
	// Audit L4: if the image object lacks both `full` and `url`, fall back
	// to an empty string (which renders a broken image the UI already
	// handles) rather than returning the whole object — which would
	// serialize as "[object Object]" into the src attribute.
	return img?.full || img?.url || "";
}

function imageSizes(image: GalleryImage | undefined) {
	return image?.fullWidth && image.fullHeight
		? `min(calc(100vw - 16px), calc((100dvh - 108px) * ${image.fullWidth / image.fullHeight}))` : "100vw";
}

/** Addresses of the large files that have arrived. */
const arrived = new SvelteSet<string>();

/**
 * The entry of the photo's own `srcset` that the page already shows. Drawn with the same `sizes`,
 * it fills the same box as the large file, and it costs no request.
 */
function loadedCandidate(image: GalleryImage | undefined, picture: HTMLImageElement | undefined) {
	if (!image?.srcset || !image.fullWidth || !image.fullHeight) return;
	if (!picture?.complete || !picture.naturalWidth) return;
	const file = { width: picture.naturalWidth, height: picture.naturalHeight };
	if (!sameProportions(file, { width: image.fullWidth, height: image.fullHeight })) return;
	return image.srcset.split(", ").find((entry) => entry.startsWith(`${picture.currentSrc} `));
}

const srcset = $derived.by(() => {
	const image = images[index];
	const small = arrived.has(getImageUrl(image))
		? undefined
		: loadedCandidate(image, pagePicture?.(index));
	return small ?? image?.srcset;
});

function requestLarge(image: GalleryImage, priority: "high" | "auto") {
	const large = new Image();
	large.fetchPriority = priority;
	large.sizes = imageSizes(image);
	if (image.srcset) large.srcset = image.srcset;
	large.src = getImageUrl(image);
	return large;
}

// One large file at a time: the photo asked for, then the next one, then the previous one. A next
// photo the page has no picture of does not wait, or a quick swipe would leave the old photo there.
$effect(() => {
	const image = images[index];
	if (!image) return;
	const waiting =
		images.length > 1
			? [images[(index + 1) % images.length], images[(index - 1 + images.length) % images.length]]
			: [];
	let current = true;
	function preloadNeighbour() {
		const neighbour = current ? waiting.shift() : undefined;
		if (!neighbour) return;
		const large = requestLarge(neighbour, "auto");
		large.onload = () => {
			arrived.add(getImageUrl(neighbour));
			preloadNeighbour();
		};
		large.onerror = preloadNeighbour;
	}
	const url = getImageUrl(image);
	const large = requestLarge(image, "high");
	large.onload = large.onerror = preloadNeighbour;
	const next = (index + 1) % images.length;
	if (!untrack(() => loadedCandidate(images[next], pagePicture?.(next)))) preloadNeighbour();
	// Decoded before it is shown, so no empty frame separates the two files. A photo that fails
	// gives up its small picture too, and shows its description like any other broken picture.
	if (!untrack(() => arrived.has(url))) {
		const show = () => arrived.add(url);
		large.decode().then(show, show);
	}
	return () => {
		current = false;
	};
});

function next() {
	offset += 1;
}

function prev() {
	offset -= 1;
}

function handleKeydown(e: KeyboardEvent & { currentTarget: HTMLDialogElement }) {
	if (e.key === "ArrowRight") next();
	if (e.key === "ArrowLeft") prev();
	trapFocus(e, e.currentTarget);
}

function handleTouchStart(e: TouchEvent) {
	isDragging = true;
	startX = e.touches[0].clientX;
	offsetX = 0;
}

function handleTouchMove(e: TouchEvent) {
	if (!isDragging) return;
	offsetX = e.touches[0].clientX - startX;
}

function handleTouchEnd() {
	isDragging = false;
	if (offsetX < -50) next();
	else if (offsetX > 50) prev();
	offsetX = 0;
}
</script>

<dialog
  use:openModal
  class="lightbox"
  onclick={(e) => {
    // Only close when the click hits the backdrop itself, not a child.
    // Removes the need for stopPropagation on the inner content div.
    if (e.target === e.currentTarget) onClose();
  }}
  oncancel={(event) => {
    event.preventDefault();
    onClose();
  }}
  onkeydown={handleKeydown}
  aria-label="Image lightbox — {images.length ? index + 1 : 0} of {images.length}"
>
  <button type="button" class="close-lightbox" aria-label="Close lightbox" onclick={onClose}>
    <XIcon size={20} aria-hidden="true" />
  </button>

  <div class="image-stage" role="document">
    {#if images.length}
    <img
      src={getImageUrl(images[index])}
      {srcset} sizes={imageSizes(images[index])}
      width={images[index]?.fullWidth ?? images[index]?.width} height={images[index]?.fullHeight ?? images[index]?.height}
      decoding="async"
      alt={images[index]?.alt || `Gallery image ${index + 1} of ${images.length}`}
      class="gallery-image"
      style="transform: translateX({offsetX}px); transition: {isDragging
        ? 'none'
        : 'transform 0.2s ease-out'}"
      ontouchstart={handleTouchStart}
      ontouchmove={handleTouchMove}
      ontouchend={handleTouchEnd}
      draggable="false"
    />
    {:else}
      <p>No images available.</p>
    {/if}

  </div>

  {#if images.length > 1}
    <div class="image-navigation">
      <button type="button" class="image-previous" aria-label="Previous image" onclick={prev}>
        <ChevronLeftIcon size={20} aria-hidden="true" />
      </button>
      <span class="image-count" aria-live="polite" aria-atomic="true">{index + 1}/{images.length}</span>
      <button type="button" class="image-next" aria-label="Next image" onclick={next}>
        <ChevronRightIcon size={20} aria-hidden="true" />
      </button>
    </div>
  {/if}
</dialog>

<style>
  @layer components {
    .lightbox {
      position: fixed;
      inset: 0;
      box-sizing: border-box;
      width: 100%;
      height: 100%;
      height: 100dvh;
      max-width: none;
      max-height: none;
      margin: 0;
      padding: max(6px, env(safe-area-inset-top)) max(8px, env(safe-area-inset-right))
        max(6px, env(safe-area-inset-bottom)) max(8px, env(safe-area-inset-left));
      border: 0;
      background: #090909;
      color: white;
      overflow: hidden;
    }

    .lightbox[open] {
      display: grid;
      grid-template-rows: 44px minmax(0, 1fr) 44px;
      gap: 4px;
    }

    .image-stage {
      display: grid;
      grid-template: minmax(0, 1fr) / minmax(0, 1fr);
      place-items: center;
      min-height: 0;
      pointer-events: none;
    }

    .gallery-image {
      width: auto;
      height: auto;
      max-width: 100%;
      max-height: 100%;
      min-height: 0;
      min-width: 0;
      object-fit: contain;
      pointer-events: auto;
    }

    .close-lightbox { justify-self: end; }
    .image-navigation {
      justify-self: center;
      display: flex;
      align-items: center;
      gap: 0.25rem;
    }

    .image-count {
      min-width: 5ch;
      text-align: center;
      font-size: var(--text-xs);
      font-variant-numeric: tabular-nums;
    }

    .lightbox button {
      display: grid;
      place-items: center;
      width: 44px;
      height: 44px;
      padding: 0;
      border: 0;
      border-radius: 50%;
      background: transparent;
      color: inherit;
      cursor: pointer;
    }

    .lightbox button:focus-visible { outline: 2px solid currentColor; }
    @media (hover: hover) {
      .lightbox button:hover { background: #282828; }
    }
  }
</style>
