import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, type Page, test as base } from "@playwright/test";

/** `status` is what every photo is answered with; photo N is 100 + N wide. */
type PhotoServer = { url: string; status: number; requests: Array<{ path: string; status: number }> };

// A real local server: request interception would bypass the browser's own image reuse.
const test = base.extend<{ photos: PhotoServer }>({
	photos: async ({ browserName: _ }, use) => {
		const photos: PhotoServer = { url: "", status: 200, requests: [] };
		const server: Server = createServer((request, response) => {
			const path = request.url ?? "";
			photos.requests.push({ path, status: photos.status });
			response.statusCode = photos.status;
			response.setHeader("Cache-Control", "private, no-store");
			if (photos.status !== 200) return void response.end("no");
			response.setHeader("Content-Type", "image/svg+xml");
			response.end(`<svg xmlns="http://www.w3.org/2000/svg" width="${100 + Number(/(\d+)\.svg$/.exec(path)?.[1])}" height="80"><rect width="100%" height="100%" fill="#74828f"/></svg>`);
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		photos.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
		await use(photos);
		server.closeAllConnections();
		await new Promise((resolve) => server.close(resolve));
	},
});

const open = (page: Page, photos: PhotoServer) =>
	page.goto(`/?fixture=delivery-downloads&count=6&thumbs=${photos.url}&previews=${photos.url}/full`);
const message = (page: Page) => page.getByText("image unavailable", { exact: true });
const requestsFor = (photos: PhotoServer, path: string) => photos.requests.filter((request) => request.path === path);
/** Runs the page's timers ahead, leaving real time for the requests they start. */
async function pass(page: Page, seconds: number) {
	for (let second = 0; second < seconds; second++) {
		await page.clock.runFor(1000);
		await page.waitForTimeout(20);
	}
}

for (const view of ["grid", "list"]) {
	test(`photos lost to a short interruption return by themselves in the ${view}`, async ({ page, photos }) => {
		photos.status = 503;
		await open(page, photos);
		await expect(page.locator(".image-btn img")).toHaveCount(0);
		await page.getByRole("button", { name: view, exact: true }).click();
		const buttons = page.locator(view === "grid" ? ".image-btn" : ".list-thumb");
		await expect(buttons).toHaveCount(6);
		// Only photos on or near the screen are tried.
		await buttons.last().scrollIntoViewIfNeeded();
		const boxes = () => buttons.evaluateAll((all) => all.map((button) => JSON.stringify(button.getBoundingClientRect())));
		const before = await boxes();
		photos.requests.length = 0;
		photos.status = 200;
		await expect.poll(() => buttons.locator("img").evaluateAll((all) =>
			(all as HTMLImageElement[]).filter((img) => img.naturalWidth > 0).map((img) => new URL(img.src).pathname)))
			.toEqual([1, 2, 3, 4, 5, 6].map((number) => `/${number}.svg`));
		expect(await boxes()).toEqual(before);
		// The page's own <img> takes over the photo that was loaded out of sight.
		expect(photos.requests.filter((request) => request.status === 200)).toHaveLength(6);
		await expect(message(page)).toHaveCount(0);
	});
}

test("a photo the server refuses ends in the message, and going online or returning asks again", async ({ page, photos }) => {
	await page.clock.install();
	photos.status = 403;
	await open(page, photos);
	await expect(page.locator(".image-btn img")).toHaveCount(0);
	await expect(message(page)).toHaveCount(0);
	await pass(page, 15);
	await expect(message(page)).toHaveCount(6);
	await pass(page, 75);
	expect(requestsFor(photos, "/1.svg")).toHaveLength(6);
	await expect(page.getByRole("button", { name: "View item 1 of 6", exact: true })).toBeVisible();

	for (const event of ["online", "visibilitychange"]) {
		await page.evaluate((name) => (name === "online" ? window : document).dispatchEvent(new Event(name)), event);
		await pass(page, 2);
		await expect(message(page)).toHaveCount(6);
		if (event === "online") await pass(page, 90);
	}
	expect(requestsFor(photos, "/1.svg")).toHaveLength(12);
	photos.status = 200;
	await pass(page, 5);
	await expect(message(page)).toHaveCount(0);
	await expect(page.locator(".image-btn img")).toHaveCount(6);
	await expect(page.locator(".image-btn img").first()).not.toHaveJSProperty("naturalWidth", 0);
});

test("a lost full-screen photo returns by itself, and the next one is made ready again", async ({ isMobile, page, photos }) => {
	await page.clock.install();
	await open(page, photos);
	await page.getByRole("button", { name: "View item 1 of 6", exact: true }).click();
	const photo = page.locator(".lightbox-content img");
	await expect(photo).toHaveJSProperty("naturalWidth", 101);
	photos.status = 503;
	await page.keyboard.press("ArrowRight");
	if (!isMobile) await page.keyboard.press("ArrowRight");
	await expect(page.locator(".lightbox-file")).toBeVisible();
	await expect(page.locator(".lightbox-file")).toHaveText("");
	await pass(page, 15);
	await expect(page.locator(".lightbox-file")).toHaveText("image unavailable");
	await expect(page.locator(".lb-close")).toBeVisible();

	photos.requests.length = 0;
	photos.status = 200;
	await pass(page, 20);
	const shown = isMobile ? 2 : 3;
	await expect(photo).toHaveJSProperty("naturalWidth", 100 + shown);
	await expect(page.locator(".lightbox-counter")).toHaveText(`${shown} / 6`);
	await expect.poll(() => photos.requests.map((request) => request.path)).toEqual([`/full/${shown}.svg`, `/full/${shown + 1}.svg`]);
});

for (const leave of ["leaving the page", "switching to another gallery"]) {
	test(`${leave} stops the tries`, async ({ page, photos }) => {
		await page.clock.install();
		photos.status = 503;
		await open(page, photos);
		await page.getByRole("button", { name: "View item 2 of 6", exact: true }).click();
		await expect(page.locator(".lightbox-file")).toBeVisible();
		if (leave === "leaving the page") {
			await page.keyboard.press("Escape");
			await page.getByRole("button", { name: "Unmount gallery" }).click();
			await expect(page.locator(".image-btn")).toHaveCount(0);
		} else {
			// The other gallery's photos all load, so every later request is a leftover try.
			photos.status = 200;
			await page.evaluate(() => Reflect.get(window, "galleryFixture").replace("b"));
			await expect(page.locator(".lightbox")).toHaveCount(0);
			await expect(page.locator(".image-btn img")).toHaveCount(48);
			await page.waitForTimeout(300);
		}
		photos.requests.length = 0;
		await page.evaluate(() => window.dispatchEvent(new Event("online")));
		await pass(page, 90);
		expect(photos.requests).toEqual([]);
	});
}
