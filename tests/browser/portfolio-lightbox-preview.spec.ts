import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, type Page, test as base } from "@playwright/test";

type Photos = {
	url: string;
	/** Files asked for, as "photo-width". */
	requests: string[];
	/** Large files asked for, by photo. */
	large: () => string[];
	release: (photo: number) => void;
	smallHeight: number;
	missing?: RegExp;
};

// A real local server: request interception would bypass the browser's own image reuse.
const test = base.extend<{ photos: Photos }>({
	photos: async ({ browserName: _ }, use) => {
		const released = new Set<string>();
		const waiting = new Map<string, Array<() => void>>();
		const photos: Photos = {
			url: "",
			requests: [],
			large: () => photos.requests.filter((name) => !isSmall(name)).map((name) => name.split("-")[0] ?? ""),
			release(photo) {
				released.add(String(photo));
				for (const answer of waiting.get(String(photo)) ?? []) answer();
			},
			smallHeight: 427,
		};
		const server = createServer((request, response) => {
			const [, name = "", photo = "", size = ""] = /\/((\d+)-(\d+))\.svg$/.exec(request.url ?? "") ?? [];
			photos.requests.push(name);
			const answer = () => {
				if (photos.missing?.test(name)) return response.writeHead(404).end();
				const width = Number(size);
				const height = width === 320 ? photos.smallHeight : Math.round((width * 4) / 3);
				response.writeHead(200, { "Cache-Control": "public, max-age=31536000, immutable", "Content-Type": "image/svg+xml" });
				response.end(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><circle cx="50%" cy="50%" r="20%" fill="#789abc"/></svg>`);
			};
			if (isSmall(name) || released.has(photo)) answer();
			else waiting.set(photo, [...(waiting.get(photo) ?? []), answer]);
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		photos.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
		await use(photos);
		server.closeAllConnections();
		await new Promise((resolve) => server.close(resolve));
	},
});

// A dense phone screen, where the grid takes the 320px files and the lightbox a larger one.
test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3 });

const isSmall = (name: string) => /-(320|768)$/.test(name);
const lightbox = (page: Page) => page.locator(".lightbox img");
/** The file on screen, or null while there is none. */
const shown = (page: Page) =>
	lightbox(page).evaluate((image: HTMLImageElement) =>
		image.complete && image.naturalWidth ? (/\/(\d+-\d+)\.svg$/.exec(image.currentSrc)?.[1] ?? null) : null,
	);

/** Four photos. Small files answer at once, large ones after `release`. */
async function openGallery(page: Page, photos: Photos) {
	await page.goto(`/?fixture=content&kind=portfolio-page&responsive&images=4&candidates=${encodeURIComponent(photos.url)}`);
	await page.locator(".image-grid img").evaluateAll((images: HTMLImageElement[]) =>
		Promise.all(images.map((image) => image.decode().catch(() => {}))),
	);
}

test("a tapped photo shows the grid's own file until the large one is ready", { tag: "@phone-chrome" }, async ({ page, photos }) => {
	await openGallery(page, photos);
	const grid = photos.requests.filter((name) => name.startsWith("2-"));
	expect(grid).toHaveLength(1);
	await page.locator(".image-grid button").nth(1).click();
	await expect.poll(() => shown(page)).toBe(grid[0]);
	await expect(lightbox(page)).toHaveAttribute("alt", "Responsive portfolio image 2");
	const before = await lightbox(page).boundingBox();

	photos.release(2);
	await expect.poll(() => shown(page)).toMatch(/^2-(1280|2048|2560)$/);
	const after = await lightbox(page).boundingBox();
	if (!before || !after) throw new Error("Missing lightbox picture");
	for (const side of ["x", "y", "width", "height"] as const)
		expect(Math.abs(after[side] - before[side])).toBeLessThan(1);
	// Only one picture is ever drawn, so a see-through photo has nothing behind it.
	await expect(lightbox(page)).toHaveCount(1);
	await expect(lightbox(page)).toHaveCSS("background-image", "none");
	expect(photos.requests.filter((name) => name.startsWith("2-"))).toHaveLength(2);
});

test("large photos load one at a time: the one asked for, the next, the previous", { tag: "@phone-chrome" }, async ({ page, photos }) => {
	await openGallery(page, photos);
	await page.locator(".image-grid button").nth(1).click();
	await expect.poll(photos.large).toEqual(["2"]);
	await page.waitForTimeout(200);
	expect(photos.large()).toEqual(["2"]);
	photos.release(2);
	await expect.poll(photos.large).toEqual(["2", "3"]);
	photos.release(3);
	await expect.poll(photos.large).toEqual(["2", "3", "1"]);
	photos.release(1);

	// The next photo is ready, so its large file shows without another request.
	await page.keyboard.press("ArrowRight");
	await expect.poll(() => shown(page)).toMatch(/^3-(1280|2048|2560)$/);
	expect(photos.large().filter((photo) => photo === "3")).toHaveLength(1);
});

test("moving on shows the new photo at once, and a late large file cannot replace it", async ({ page, photos }) => {
	await openGallery(page, photos);
	await page.locator(".image-grid button").first().click();
	await expect.poll(() => shown(page)).toMatch(/^1-(320|768)$/);
	await page.getByRole("button", { name: "Next image" }).click();
	await expect.poll(() => shown(page)).toMatch(/^2-(320|768)$/);
	await expect(page.locator(".image-count")).toHaveText("2/4");
	photos.release(1);
	await page.waitForTimeout(200);
	expect(await shown(page)).toMatch(/^2-(320|768)$/);
	expect(photos.large()).toEqual(["1", "2"]);
	photos.release(2);
	await expect.poll(() => shown(page)).toMatch(/^2-(1280|2048|2560)$/);
});

test("a next photo without a small file loads at once, so a quick swipe does not leave the old photo", async ({ page, photos }) => {
	photos.missing = /^3-(320|768)$/;
	await openGallery(page, photos);
	await page.locator(".image-grid button").nth(1).click();
	await expect.poll(photos.large).toEqual(["2", "3"]);
	const next = page.waitForResponse(/\/3-(1280|2048|2560)\.svg$/);
	photos.release(3);
	await (await next).finished();

	// Photo 2 has still not arrived.
	await page.keyboard.press("ArrowRight");
	await expect.poll(() => shown(page)).toMatch(/^3-(1280|2048|2560)$/);
	expect(photos.large().filter((photo) => photo === "3")).toHaveLength(1);
});

test("a small file whose height the browser rounds down is still used", async ({ page, photos }) => {
	// Reported as 90 x 119, for a photo that is 90 x 120.02 at that size.
	photos.smallHeight = 424;
	await openGallery(page, photos);
	await page.locator(".image-grid button").nth(1).click();
	await expect.poll(() => shown(page)).toMatch(/^2-(320|768)$/);
});

for (const [name, change] of [
	["has other proportions", { smallHeight: 320 }],
	["never loaded", { missing: /-(320|768)$/ }],
] as const) {
	test(`a small file that ${name} is not used`, async ({ page, photos }) => {
		Object.assign(photos, change);
		await openGallery(page, photos);
		await page.locator(".image-grid button").nth(1).click();
		await expect.poll(photos.large).toEqual(["2", "3"]);
		expect(await shown(page)).toBeNull();
		photos.release(2);
		await expect.poll(() => shown(page)).toMatch(/^2-(1280|2048|2560)$/);
	});
}

test("a large file that fails leaves a broken picture with its description, and neighbours still load", async ({ page, photos }) => {
	photos.missing = /^2-(1280|2048|2560)$/;
	await openGallery(page, photos);
	await page.locator(".image-grid button").nth(1).click();
	await expect.poll(() => shown(page)).toMatch(/^2-(320|768)$/);
	photos.release(2);
	await expect.poll(() => shown(page)).toBeNull();
	await expect(lightbox(page)).toHaveAttribute("alt", "Responsive portfolio image 2");
	await expect.poll(photos.large).toContain("3");
});
