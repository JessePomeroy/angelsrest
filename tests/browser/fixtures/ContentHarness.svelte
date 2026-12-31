<script lang="ts">
import { draftPreviewData } from "./draftPreview";
import About from "../../../src/routes/about/+page.svelte";
import Home from "../../../src/routes/+page.svelte";
import GalleryModal from "../../../src/lib/components/GalleryModal.svelte";
import PortfolioGallery from "../../../src/routes/gallery/[slug]/+page.svelte";
import PortfolioIndex from "../../../src/routes/gallery/+page.svelte";
import CartDrawer from "../../../src/lib/components/cart/CartDrawer.svelte";
import { cartUI } from "../../../src/lib/shop/cartUI.svelte";
import ThemeSwitcher from "../../../src/lib/components/ThemeSwitcher.svelte";
const params = new URLSearchParams(window.location.search);
const kind = params.get("kind") ?? "about";
const portrait = params.get("portfolio-image") ?? "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="400"><rect width="300" height="400" fill="#789abc"/></svg>');
const replacementPortrait = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="400"><rect width="300" height="400" fill="#bc9876"/></svg>');
const data = $state({
 ...draftPreviewData,
  siteSettings: { artistName: null, siteTitle: null, tagline: null, logoUrl: null, socialLinks: [], seo: { description: null, ogImageUrl: null, keywords: [] } },
  instagramUrl: "https://example.invalid/photographer",
  content: {
    siteUrl: "https://example.invalid",
    about: { displayName: "Fixture photographer", introduction: "Photography for people and places.", portrait: { src: params.get("portrait") || portrait, altText: "Portrait fixture", sourceSha256: null }, seo: { description: "Fixture description", imageUrl: null } },
    contact: { email: "fixture@example.invalid", phone: null, inquiryChoices: [], heading: "Get in touch", intro: ["Tell me about your project.", "Available for commissions."], confirmationMessage: "Thank you for your message.", booking: { enabled: true, url: "https://cal.com/fixture/photos", calLink: "fixture/photos", label: "Book a session", intro: "Choose a time for your session." } },
  },
});
let open = $state(false);
let mounted = $state(true);
let aboutMounted = $state(!params.has("defer-about"));
const imageCount = Number(params.get("images") ?? 2);
const images = [{ full: portrait, alt: "First portfolio image" }, { full: `${portrait}#2`, alt: "Second portfolio image" }].slice(0, imageCount);
const mixedImages = [
  { width: 600, height: 400, color: "#789abc" },
  { width: 300, height: 400, color: "#bc9876" },
  { width: 400, height: 400, color: "#74828f" },
  { width: 600, height: 300, color: "#938176" },
  { width: 400, height: 600, color: "#758f7b" },
  { width: 600, height: 400, color: "#8b789c" },
].map(({ width, height, color }, index) => {
  const full = "data:image/svg+xml," + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${height}" fill="${color}"/></svg>`);
  return { full, thumbnail: full, width, height, fullWidth: width, fullHeight: height, srcset: `${full} ${width}w`, alt: `Portfolio photograph ${index + 1}` };
});
const responsiveImages = Array.from({ length: imageCount }, (_, position) => position + 1).map((index) => {
  // Real addresses are absolute, and the lightbox compares them with the address the grid loaded.
  const url = (width: number) => new URL(`/portfolio-candidates/${index}-${width}.svg`, params.get("candidates") ?? location.href).href;
  return { thumbnail: url(768), full: url(2048), width: 768, height: 1024, fullWidth: 2048, fullHeight: 2731,
    srcset: [320, 768, 1280, 2048, 2560].map(width => `${url(width)} ${width}w`).join(", "), alt: `Responsive portfolio image ${index}` };
});
const portfolioImages = params.has("responsive") ? responsiveImages : params.has("mixed") ? mixedImages : images.map(image => ({ ...image, thumbnail: image.full, width: 300, height: 400, fullWidth: 300, fullHeight: 400, srcset: `${image.full} 300w` }));
</script>

<ThemeSwitcher />
{#if kind === "about"}
  {#if aboutMounted}<About {data} />{:else}<button type="button" onclick={() => aboutMounted = true}>Show About</button>{/if}
  {#if params.has("replace-portrait")}
    <button type="button" onclick={() => data.content.about.portrait.src = params.get("replace-portrait") || replacementPortrait}>Replace portrait</button>
  {/if}
{:else if kind === "home"}
  <Home />
{:else if kind === "portfolio-page"}
  <PortfolioGallery data={{ siteSettings: data.siteSettings, gallery: { title: "Fixture portfolio", description: null, seo: null, canonicalUrl: "https://example.invalid/gallery/fixture", images: portfolioImages } }} />
{:else if kind === "portfolio-index"}
  <PortfolioIndex data={{ siteSettings: data.siteSettings, galleries: mixedImages.map((image, index) => ({ title: `Portfolio collection ${index + 1}`, slug: `fixture-${index + 1}`, preview: image.full, previewWidth: image.width, previewHeight: image.height })) }} />
{:else}
  <button type="button" onclick={() => open = true}>Open portfolio lightbox</button>
  <a href="#outside">Outside lightbox link</a>
  <button type="button" onclick={() => mounted = false}>Remove lightbox host</button>
  <button type="button" onclick={() => cartUI.open()}>Open overlapping cart</button>
  {#if mounted && open}<GalleryModal {images} currentIndex={0} onClose={() => open = false} />{/if}
  <CartDrawer />
{/if}
