<script lang="ts">
/**
 * Gallery Detail Page
 * Shows all images in a single gallery with masonry layout.
 * Click an image to open the lightbox modal.
 *
 * Images are optimized:
 * - responsive immutable derivatives for the grid and lightbox
 * - intrinsic dimensions reserve each image's space before loading
 */

import MagneticImages from "$lib/components/MagneticImages.svelte";
import GalleryModal from "$lib/components/GalleryModal.svelte";
import SEO from "$lib/components/SEO.svelte";

// Page data from the load function (contains gallery object with images)
let { data } = $props();

// Modal state
let modalOpen = $state(false); // Whether the lightbox is visible
let selectedIndex = $state(0); // Which image to show in the lightbox
const gridPictures: HTMLImageElement[] = $state([]);

// Open the modal at a specific image index
function openModal(index: number) {
	selectedIndex = index;
	modalOpen = true;
}
</script>

<SEO
  title="{data.gallery.title} | angel's rest"
  description={data.gallery.seo?.description || data.gallery.description || `Photo gallery: ${data.gallery.title}`}
  image={data.gallery.seo?.ogImageUrl || data.gallery.images[0]?.full || undefined}
  url={data.gallery.canonicalUrl}
/>

<section class="gallery-detail">
  <header class="gallery-heading">
    <a href="/gallery">← back</a>
    <h1>{data.gallery.title}</h1>
  </header>

  <!-- 
    Masonry image grid using CSS columns
    - columns-2/3/4 creates the masonry effect (images flow into columns)
    - break-inside-avoid prevents images from splitting across columns
    - Phones: 90px, not the true width, keeps 2x to 3.5x screens on the 320px
      file (about 1.8x sharpness). The 768px file is 4 to 5 times the bytes.
      Tapping a photo still opens the large version.
      The same for a phone on its side. Otherwise turning it fetches every photo seen so far again.
  -->
  <MagneticImages>
    <div class="image-grid">
      {#each data.gallery.images as image, i (image.full ?? i)}
        <button
          class="image-button"
          data-magnetic-item
          onclick={() => openModal(i)}
          aria-label={image.alt ? `View image ${i + 1}: ${image.alt}` : `View image ${i + 1}`}
        >
          <img data-water-lens bind:this={gridPictures[i]}
            src={image.thumbnail} srcset={image.srcset}
            sizes="(max-width: 1000px) and (max-height: 480px) 90px, (min-width: 1100px) calc((min(100vw, 1400px) - 104px) / 4), (min-width: 768px) calc((100vw - 96px) / 3), (min-width: 481px) calc((100vw - 40px) / 2), 90px"
            width={image.width} height={image.height}
            alt={image.alt || "Gallery image " + (i + 1)}
            loading={i === 0 ? "eager" : "lazy"} decoding="async"
          />
        </button>
      {/each}
    </div>
  </MagneticImages>
</section>

<!-- 
  Lightbox modal
  - Only rendered when modalOpen is true
  - Passes the images array, starting index, and close callback
  - Shows the grid's own picture until the large one has loaded
-->
{#if modalOpen}
  <GalleryModal
    images={data.gallery.images}
    currentIndex={selectedIndex}
    onClose={() => (modalOpen = false)}
    pagePicture={(index) => gridPictures[index]}
  />
{/if}

<style>
  .gallery-detail { width: 100%; }
  .gallery-heading { min-height: 88px; margin-bottom: 8px; border-bottom: 1px solid color-mix(in srgb, currentColor 15%, transparent); }
  .gallery-heading a { color: color-mix(in srgb, currentColor 88%, transparent); font-size: 0.72rem; letter-spacing: 0.06em; }
  .gallery-heading a:hover { color: currentColor; }
  .gallery-heading h1 { margin-top: 8px; font-size: 1.35rem; font-weight: 500; }
  .image-grid { columns: 2; column-gap: 8px; }
  .image-button { display: block; width: 100%; margin: 0 0 8px; padding: 0; break-inside: avoid; border: 0; background: transparent; cursor: zoom-in; }
  .image-button img { display: block; width: 100%; height: auto; }
  @media (min-width: 768px) { .image-grid { columns: 3; } }
  @media (min-width: 1100px) { .image-grid { columns: 4; } }
</style>
