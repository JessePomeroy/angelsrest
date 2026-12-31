import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, type Page, test as base } from "@playwright/test";

type Photos = {
	url: string;
	/** Files asked for, as "photo/file". */
	requests: string[];
	/** Lets the held files through: the large one, or every file on a print set. */
	release: () => void;
	held: RegExp;
	smallHeight: number;
	missing?: RegExp;
};

// A real local server: request interception would bypass the browser's own image reuse.
const test = base.extend<{ photos: Photos }>({
	photos: async ({ browserName: _ }, use) => {
		let open: () => void = () => {};
		const released = new Promise<void>((resolve) => {
			open = resolve;
		});
		const photos: Photos = { url: "", requests: [], release: () => open(), held: /display-/, smallHeight: 427 };
		const server = createServer(async (request, response) => {
			const name = /\/([\w-]+\/[\w-]+)\.svg$/.exec(request.url ?? "")?.[1] ?? "";
			photos.requests.push(name);
			if (photos.held.test(name)) await released;
			if (photos.missing?.test(name)) return response.writeHead(404).end();
			const width = name.endsWith("thumb") ? 320 : name.endsWith("card") ? 768 : 1280;
			const height = width === 320 ? photos.smallHeight : Math.round((width * 4) / 3);
			response.writeHead(200, { "Cache-Control": "public, max-age=31536000, immutable", "Content-Type": "image/svg+xml" });
			response.end(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><circle cx="50%" cy="50%" r="20%" fill="#789abc"/></svg>`);
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		photos.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
		await use(photos);
		open();
		server.closeAllConnections();
		await new Promise((resolve) => server.close(resolve));
	},
});

// A dense phone screen, where the shop list takes the 320px file.
test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3 });

const main = (page: Page) => page.locator(".main-image");
/** The file on screen, or null while there is none. */
const shown = (page: Page) =>
	main(page).evaluate((image: HTMLImageElement) =>
		image.complete && image.naturalWidth ? (/\/([\w-]+)\.svg$/.exec(image.currentSrc)?.[1] ?? null) : null,
	);
const top = async (page: Page, selector: string) => (await page.locator(selector).boundingBox())?.y;

async function visit(page: Page, photos: Photos, query = "") {
	// "commit" and not "load": a page is only loaded once its held photo arrives.
	await page.goto(`/?fixture=product-photo&photos=${encodeURIComponent(photos.url)}${query}`, { waitUntil: "commit" });
}

async function tapInShop(page: Page) {
	const picture = page.locator(".catalog-entry img");
	await picture.evaluate((image: HTMLImageElement) => image.decode());
	await picture.click();
	await expect(page.locator(".product-title")).toBeVisible();
}

test("a product opened from the shop list shows the list's own file until the large one is ready", { tag: "@phone-chrome" }, async ({ page, photos }) => {
	await visit(page, photos);
	await tapInShop(page);
	await expect.poll(() => shown(page)).toBe("thumb");
	await expect(main(page)).toHaveAttribute("alt", "Fixture photo");
	const title = await top(page, ".product-title");
	const before = await main(page).boundingBox();

	photos.release();
	await expect.poll(() => shown(page)).toBe("display-1280");
	expect(await top(page, ".product-title")).toBeCloseTo(title ?? 0, 0);
	const after = await main(page).boundingBox();
	expect(after?.width).toBe(before?.width);
	expect(after?.height).toBeCloseTo(before?.height ?? 0, 0);
	// Only one picture is ever drawn, so a see-through photo has nothing behind it.
	await expect(main(page)).toHaveCSS("background-image", "none");
	expect(photos.requests).toEqual(["main/thumb", "main/display-1280"]);

	// Going back and opening it again asks for nothing.
	await page.locator(".back-link").click();
	await tapInShop(page);
	await expect.poll(() => shown(page)).toBe("display-1280");
	expect(photos.requests).toHaveLength(2);
});

test("a product opened directly keeps the photo's space free and downloads only the large file", { tag: "@phone-chrome" }, async ({ page, photos }) => {
	await visit(page, photos, "&screen=product");
	await expect(page.locator(".product-title")).toBeVisible();
	await expect.poll(() => photos.requests).toEqual(["main/display-1280"]);
	expect(await shown(page)).toBeNull();
	const title = await top(page, ".product-title");
	photos.release();
	await expect.poll(() => shown(page)).toBe("display-1280");
	expect(await top(page, ".product-title")).toBeCloseTo(title ?? 0, 0);
	expect(photos.requests).toHaveLength(1);
});

test("a print set keeps the space of its photos free", { tag: "@phone-chrome" }, async ({ page, photos }) => {
	photos.held = /./;
	await visit(page, photos, "&screen=set");
	await expect(page.locator(".set-title")).toBeVisible();
	await expect.poll(() => photos.requests.length).toBe(2);
	const title = await top(page, ".set-title");
	photos.release();
	await page.locator(".set-image").evaluateAll((images: HTMLImageElement[]) => Promise.all(images.map((image) => image.decode())));
	expect(await top(page, ".set-title")).toBeCloseTo(title ?? 0, 0);
});

for (const [name, change, query] of [
	["with other proportions", { smallHeight: 320 }, ""],
	["of a product without a known size", {}, "&unsized"],
] as const) {
	test(`a small file ${name} is not used`, async ({ page, photos }) => {
		Object.assign(photos, change);
		await visit(page, photos, query);
		await tapInShop(page);
		await expect.poll(() => photos.requests).toEqual(["main/thumb", "main/display-1280"]);
		expect(await shown(page)).toBeNull();
		photos.release();
		await expect.poll(() => shown(page)).toBe("display-1280");
	});
}

test("a large file that fails leaves a broken picture with its description, not the small one", async ({ page, photos }) => {
	photos.missing = /display-/;
	await visit(page, photos);
	await tapInShop(page);
	await expect.poll(() => shown(page)).toBe("thumb");
	photos.release();
	await expect.poll(() => shown(page)).toBeNull();
	await expect(main(page)).toHaveAttribute("alt", "Fixture photo");
});
