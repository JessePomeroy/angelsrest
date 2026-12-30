<script lang="ts">
import { onDestroy, tick } from "svelte";
import { configureFavoriteMutation, configureGalleryPages } from "./convex";
import type { Id } from "$convex/dataModel";
import DeliveryGallery from "../../../src/routes/delivery/[token]/+page.svelte";
import Toaster from "../../../src/lib/components/Toaster.svelte";
import { deliveryData } from "./data";
let mounted = $state(true);
let galleryPage = $state<ReturnType<typeof DeliveryGallery>>();
const params = new URLSearchParams(window.location.search);
const large = params.has("large");
const filename = params.get("filename");
const raw = params.has("raw");
const video = params.has("video");
const portraitPreview = params.has("portrait")
 ? "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="480" height="960"><rect width="480" height="960" fill="#74828f"/></svg>')
 : null;
const previewServer = params.get("previews");
const thumbServer = params.get("thumbs");
const completeData = {
 ...deliveryData,
 accessGrant: "fixture-grant",
 workerUrl: params.get("worker") ?? "http://127.0.0.1:5196",
 gallery: { ...deliveryData.gallery, downloadEnabled: params.get("downloads") !== "false", favoritesEnabled: params.get("favorites") !== "false" },
 images: Array.from({ length: Number(params.get("count")) || deliveryData.images.length }, (_, index) => deliveryData.images[index % deliveryData.images.length]).map((image, index) => ({
  ...image,
  _id: params.has("count") ? `fixture-image-${index}` as Id<"galleryImages"> : image._id,
  r2Key: params.has("numbered") ? `original/${index + 1}.jpg` : image.r2Key,
  filename: filename ?? (params.has("numbered") ? `photo-${index + 1}.jpg` : image.filename),
  canPreview: !raw,
  fileLabel: raw ? filename?.split(".").at(-1)?.toUpperCase() ?? "RAW" : video ? "MP4" : image.fileLabel,
  thumbUrl: thumbServer ? `${thumbServer}/${index + 1}.svg` : image.thumbUrl,
  previewUrl: previewServer
   ? `${previewServer}/${index + 1}.svg`
   : video
   ? `https://gallery-worker.thinkingofview.workers.dev/image/fixture-${index}.mp4?token=fixture-token`
   : portraitPreview ?? image.previewUrl,
  isVideo: video,
  isFavorite: index < 2,
  sizeBytes: large ? 1024 ** 3 : 100,
  downloadUrl: `/fixture-download/${index}`,
 })),
};
const paginated = params.has("paged");
/** The gallery's photos now; some can be deleted while the visitor is away. */
let rows = completeData.images;
const loadData = () => ({ ...completeData,
	imagePage: paginated ? { cursor: "48", isDone: rows.length <= 48 } : null,
	gallery: { ...completeData.gallery, imageCount: rows.length },
	images: paginated ? rows.slice(0, 48) : rows,
});
const initialData = loadData();
let data = $state.raw(initialData);
let left = { y: 0, places: "null" };
const replacementData = { ...completeData,
 token: "fixture-token-b", accessGrant: "fixture-grant-b",
 gallery: { ...completeData.gallery, _id: "fixture-gallery-b" as Id<"galleries">, name: "Replacement gallery", imageCount: 60 },
 imagePage: null,
 images: Array.from({ length: 60 }, (_, index) => completeData.images[index % completeData.images.length]).map((image, index) => ({ ...image,
  _id: `fixture-b-image-${index}` as Id<"galleryImages">, filename: `replacement-${index + 1}.jpg`,
 })),
};
const pendingFavorites: Array<{ resolve: () => void; reject: (error: Error) => void }> = [];
const pendingPages: Array<{ resolve: () => void; reject: (error: Error) => void }> = [];
Object.defineProperty(window, "galleryFixture", { configurable: true, value: {
 async replace(source: "a" | "b") { data = source === "a" ? initialData : replacementData; await tick(); },
 async renewGrant() { data = { ...data, accessGrant: `${data.accessGrant}-renewed` }; await tick(); },
 /** Leaves and returns the way SvelteKit does: it stores the place as text, scrolls, and hands the place back. */
 leave() {
  left = { y: window.scrollY, places: JSON.stringify([galleryPage?.snapshot.capture()]) };
  mounted = false;
  return left.places;
 },
 async comeBack({ deleted = [], place }: { deleted?: number[]; place?: unknown } = {}) {
  if (place) left = { y: 1e6, places: JSON.stringify([place]) };
  rows = rows.filter((_, index) => !deleted.includes(index + 1));
  data = loadData();
  requests.length = 0;
  mounted = true;
  await tick();
  window.scrollTo(0, left.y);
  galleryPage?.snapshot.restore(JSON.parse(left.places)[0]);
 },
 async refresh() { data = { ...data, images: [...data.images] }; await tick(); },
 async releasePage(fail = false) {
  const pending = pendingPages.shift();
  if (!pending) throw new Error("No held page request");
  if (fail) pending.reject(new Error("Synthetic held page failure")); else pending.resolve();
  await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
 },
 async releaseFavorite(fail = false) {
  const pending = pendingFavorites.shift();
  if (!pending) throw new Error("No held favorite request");
  if (fail) pending.reject(new Error("Synthetic held favorite failure")); else pending.resolve();
  await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
 },
 get heldFavorites() { return pendingFavorites.length; },
 get heldPages() { return pendingPages.length; },
} });
const requests: Array<{ cursor: string | null; selection: unknown }> = [];
Object.defineProperty(window, "galleryPageRequests", { value: requests, configurable: true });
let failedOnce = false;
onDestroy(configureFavoriteMutation(async () => {
 if (!params.has("hold-favorites")) throw new Error("Unexpected favorite mutation in browser fixture");
 await new Promise<void>((resolve, reject) => pendingFavorites.push({ resolve, reject }));
 return null;
}));
onDestroy(configureGalleryPages(async (args) => {
	requests.push({ cursor: args.cursor, selection: args.selection });
 if (params.has("hold-pages")) await new Promise<void>((resolve, reject) => pendingPages.push({ resolve, reject }));
	if (params.has("slow-pages")) await new Promise((resolve) => setTimeout(resolve, 500));
	if (params.has("fail-page-once") && !failedOnce) { failedOnce = true; throw new Error("Synthetic page failure"); }
	const offset = Number(args.cursor ?? 0);
	const selection = args.selection;
	// The backend plans downloads with 500 photos in one request. The default keeps the short pages other tests count.
	const size = args.selection && params.has("large-pages") ? 500 : 48;
	// Current backend: small favorites and selected sets arrive in one call. The default paging is the earlier one.
	if (params.has("one-call-selections") && args.cursor === null && selection && selection.kind !== "all") return {
		page: rows.filter((image) => selection.kind === "selected" ? selection.ids.includes(image._id) : image.isFavorite),
		isDone: true, continueCursor: "", totalCount: rows.length, previewSources: [],
	};
	return { page: rows.slice(offset, offset + size).filter((image) => !selection || (selection.kind === "all"
		? !selection.excludedIds.includes(image._id) : selection.kind === "selected" ? selection.ids.includes(image._id) : image.isFavorite)),
		isDone: offset + size >= rows.length, continueCursor: String(offset + size),
		totalCount: rows.length, previewSources: [],
	};
}));

</script>
<button type="button" onclick={() => mounted = !mounted}>{mounted ? "Unmount gallery" : "Mount gallery"}</button>
{#if mounted}<DeliveryGallery bind:this={galleryPage} {data} form={null} />{/if}
<Toaster />
