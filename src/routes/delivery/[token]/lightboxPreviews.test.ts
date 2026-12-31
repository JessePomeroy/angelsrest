import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createLightboxPreviews } from "./lightboxPreviews";

/** Stands in for the browser's Image: `src` starts a request, and the test decides how it ends. */
class FakeImage {
	static requests: FakeImage[] = [];
	onload: (() => void) | null = null;
	onerror: (() => void) | null = null;
	naturalWidth = 0;
	naturalHeight = 0;
	url = "";
	set src(url: string) {
		this.url = url;
		FakeImage.requests.push(this);
	}
	removeAttribute() {
		this.url = "";
	}
	finish(width = 2048, height = 1365) {
		this.naturalWidth = width;
		this.naturalHeight = height;
		this.onload?.();
	}
}

const requested = () => FakeImage.requests.map((image) => image.url || "released");
const newest = () => FakeImage.requests.at(-1) as FakeImage;

function device(hints: { deviceMemory?: number; connection?: object } = {}, coarse = false) {
	vi.stubGlobal("Image", FakeImage);
	vi.stubGlobal("navigator", hints);
	vi.stubGlobal("matchMedia", () => ({ matches: coarse }));
}

/** Opens the lightbox at `from` and steps to `to`, letting every photo and preload finish. */
function walk(previews: ReturnType<typeof createLightboxPreviews>, to: number, height?: number) {
	for (let index = 1; index <= to; index++) {
		previews.show(`photo-${index}`, `photo-${index + 1}`);
		previews.loaded();
		for (let count = 0; count !== FakeImage.requests.length; ) {
			count = FakeImage.requests.length;
			if (!newest().naturalWidth) newest().finish(2048, height);
		}
	}
}

beforeEach(() => {
	FakeImage.requests = [];
	device();
});
afterEach(() => vi.unstubAllGlobals());

test("only the next photo is requested, and only once the current one has loaded", () => {
	const previews = createLightboxPreviews();
	previews.show("a", "b");
	expect(requested()).toEqual([]);
	previews.loaded();
	expect(requested()).toEqual(["a"]);
	newest().finish();
	expect(requested()).toEqual(["a", "b"]);
	newest().finish();
	previews.loaded();
	expect(requested()).toEqual(["a", "b"]);
});

test("phones preload only after a first step, and wait again after closing", () => {
	device({}, true);
	const previews = createLightboxPreviews();
	const openAt = (url: string, next: string) => {
		previews.show(url, next);
		previews.loaded();
		newest().finish();
	};
	openAt("a", "b");
	// More of the gallery arriving is not a step.
	previews.show("a", "b2");
	expect(requested()).toEqual(["a"]);
	openAt("b2", "c");
	expect(requested()).toEqual(["a", "b2", "c"]);

	previews.clear();
	FakeImage.requests = [];
	openAt("x", "y");
	expect(requested()).toEqual(["x"]);
});

test("a preload is dropped when the client goes elsewhere and kept when they go to it", () => {
	const previews = createLightboxPreviews();
	previews.show("b", "c");
	previews.loaded();
	newest().finish();
	previews.show("c", "d");
	expect(requested()).toEqual(["b", "c"]);
	previews.show("b", "a");
	expect(requested()).toEqual(["b", "released", "a"]);
});

test.each([
	{ name: "desktop, by count", hints: {}, coarse: false, height: 1365, held: 8 },
	{ name: "desktop, by size", hints: {}, coarse: false, height: 3072, held: 6 },
	{ name: "phone, by count", hints: {}, coarse: true, height: 1365, held: 3 },
	{ name: "phone, by size", hints: {}, coarse: true, height: 4096, held: 2 },
	{ name: "low memory", hints: { deviceMemory: 4 }, coarse: false, height: 1365, held: 3 },
	{ name: "oversized photo", hints: {}, coarse: true, height: 16384, held: 1 },
])("held photos stay bounded and are released: $name", ({ hints, coarse, height, held }) => {
	device(hints, coarse);
	const previews = createLightboxPreviews();
	walk(previews, 40, height);
	const kept = requested().filter((url) => url !== "released");
	expect(kept).toHaveLength(held);
	expect(kept.at(-1)).toBe("photo-41");
	previews.clear();
	expect(requested().every((url) => url === "released")).toBe(true);
});

test.each([{ saveData: true }, { effectiveType: "2g" }, { effectiveType: "slow-2g" }])(
	"nothing is preloaded on a connection reporting %o, but seen photos are still held",
	(connection) => {
		device({ connection });
		const previews = createLightboxPreviews();
		previews.show("a", "b");
		previews.loaded();
		newest().finish();
		expect(requested()).toEqual(["a"]);
	},
);

test("a failed preload is forgotten, and allows one retry only if the lightbox was sharing it", () => {
	const previews = createLightboxPreviews();
	previews.show("a", "b");
	previews.loaded();
	newest().finish();
	newest().onerror?.();
	previews.show("b", "c");
	expect(previews.shouldRetry("b")).toBe(false);

	previews.show("a", "b");
	expect(newest().url).toBe("b");
	previews.show("b", "c");
	newest().onerror?.();
	expect(previews.shouldRetry("b")).toBe(true);
	expect(previews.shouldRetry("b")).toBe(false);
});

test("closing stops an unfinished preload from holding or requesting anything", () => {
	const previews = createLightboxPreviews();
	previews.show("a", "b");
	previews.loaded();
	newest().finish();
	const preload = newest();
	previews.clear();
	preload.finish();
	previews.loaded();
	expect(requested()).toEqual(["released", "released"]);
});
