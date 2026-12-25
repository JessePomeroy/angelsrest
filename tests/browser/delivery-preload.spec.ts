import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, type Page, test as base } from "@playwright/test";

type Answer = (response: ServerResponse, photo: number, attempt: number) => boolean | undefined;
type PreviewServer = { url: string; requests: number[]; answer?: Answer };

/** Photo N is 100 + N pixels wide, so its size proves which photo is on screen. */
const photo = (number: number) =>
	`<svg xmlns="http://www.w3.org/2000/svg" width="${100 + number}" height="80"><rect width="100%" height="100%" fill="#74828f"/></svg>`;

// A real local server: request interception would bypass the browser's own image reuse.
const test = base.extend<{ previews: PreviewServer }>({
	previews: async ({ browserName: _ }, use) => {
		const previews: PreviewServer = { url: "", requests: [] };
		const server = createServer((request, response) => {
			const number = Number(/(\d+)\.svg$/.exec(request.url ?? "")?.[1]);
			previews.requests.push(number);
			const attempt = previews.requests.filter((requested) => requested === number).length;
			response.setHeader("Cache-Control", "private, no-store");
			response.setHeader("Content-Type", "image/svg+xml");
			if (!previews.answer?.(response, number, attempt)) response.end(photo(number));
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		previews.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
		await use(previews);
		server.closeAllConnections();
		await new Promise((resolve) => server.close(resolve));
	},
});

async function open(page: Page, previews: PreviewServer, position: number, extra = "count=60") {
	await page.goto(`/?fixture=delivery-downloads&${extra}&previews=${encodeURIComponent(previews.url)}`);
	await page.getByRole("button", { name: new RegExp(`^View item ${position} of `) }).click();
}

async function expectPhoto(page: Page, number: number) {
	await expect(page.locator(".lightbox-counter")).toHaveText(new RegExp(`^${number} / `));
	await expect(page.locator(".lightbox-content img")).toHaveJSProperty("naturalWidth", 100 + number);
}

/** Phones start preloading at the first step, so arrive at `position` by taking one. */
async function openWithStep(page: Page, previews: PreviewServer, position: number) {
	await open(page, previews, position - 1);
	await expectPhoto(page, position - 1);
	await page.keyboard.press("ArrowRight");
	await expectPhoto(page, position);
}

test("the next photo is ready before it is asked for, and seen photos are not downloaded again", async ({ page, previews }) => {
	await openWithStep(page, previews, 10);
	for (const next of [11, 12, 13]) {
		await expect.poll(() => previews.requests).toContain(next);
		await page.keyboard.press("ArrowRight");
		await expectPhoto(page, next);
	}
	await expect.poll(() => previews.requests).toEqual([9, 10, 11, 12, 13, 14]);
	await page.keyboard.press("ArrowLeft");
	await expectPhoto(page, 12);
	await page.keyboard.press("ArrowLeft");
	await expectPhoto(page, 11);
	// Going back preloads backwards. Phones keep fewer photos, so 11 and 10 are fetched again there.
	await expect.poll(() => previews.requests.filter((number) => number > 11)).toEqual([12, 13, 14]);
	await page.keyboard.press("Escape");
	await expect(page.locator(".lightbox")).toHaveCount(0);
});

test("opening one photo costs one extra download at most, and none on phones", async ({ isMobile, page, previews }) => {
	const expected = isMobile ? [10] : [10, 11];
	await open(page, previews, 10);
	await expectPhoto(page, 10);
	await expect.poll(() => previews.requests).toEqual(expected);
	await page.waitForTimeout(300);
	expect(previews.requests).toEqual(expected);
});

test("closing the lightbox or leaving the page forgets the photos", async ({ page, previews }) => {
	await openWithStep(page, previews, 10);
	await expect.poll(() => previews.requests).toEqual([9, 10, 11]);
	await page.keyboard.press("Escape");
	await openWithStep(page, previews, 11);
	await expect.poll(() => previews.requests.filter((number) => number === 11)).toHaveLength(2);
	await expect.poll(() => previews.requests).toContain(12);
	await page.waitForTimeout(100);
	await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide")));
	await page.keyboard.press("ArrowRight");
	await expectPhoto(page, 12);
	await expect.poll(() => previews.requests.filter((number) => number === 12)).toHaveLength(2);
});

test("holding the arrow key never shows a different photo from the counter", async ({ page, previews }) => {
	await open(page, previews, 1);
	await page.locator(".lightbox").evaluate(async (lightbox) => {
		const step = (key: string) => lightbox.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
		for (let count = 0; count < 30; count++) {
			step("ArrowRight");
			await new Promise((resolve) => setTimeout(resolve, count % 3 ? 30 : 0));
		}
		for (let count = 0; count < 9; count++) {
			step("ArrowLeft");
			await new Promise((resolve) => setTimeout(resolve, 5));
		}
	});
	const position = Number.parseInt((await page.locator(".lightbox-counter").textContent()) ?? "", 10);
	expect(position).toBeGreaterThan(1);
	await expectPhoto(page, position);
	await expect(page.locator(".lightbox-file")).toHaveCount(0);
});

test("a preload that fails never marks the photo as unavailable", async ({ page, previews }) => {
	const failures: Array<() => void> = [];
	previews.answer = (response, number, attempt) => {
		if (number === 11 && attempt === 1) {
			response.statusCode = 503;
			response.end();
			return true;
		}
		if (number === 12 && attempt === 1) {
			response.write(photo(number).slice(0, 40));
			failures.push(() => response.destroy());
			return true;
		}
	};
	await openWithStep(page, previews, 10);
	await expect.poll(() => previews.requests).toEqual([9, 10, 11]);
	// The first failure arrived before the photo was opened.
	await page.waitForTimeout(100);
	await page.keyboard.press("ArrowRight");
	await expectPhoto(page, 11);
	// The second connection drops while the lightbox is waiting for the same photo.
	await expect.poll(() => failures.length).toBe(1);
	await page.keyboard.press("ArrowRight");
	await expect(page.locator(".lightbox-counter")).toHaveText("12 / 60");
	failures[0]();
	await expectPhoto(page, 12);
	await expect(page.locator(".lightbox-file")).toHaveCount(0);
});

test("a photo the server refuses is shown as unavailable, as without preloading", async ({ page, previews }) => {
	previews.answer = (response, number) => {
		if (number !== 11) return;
		response.statusCode = 403;
		response.end("Forbidden");
		return true;
	};
	await openWithStep(page, previews, 10);
	await expect.poll(() => previews.requests).toContain(11);
	await page.keyboard.press("ArrowRight");
	await expect(page.locator(".lightbox-file")).toHaveText("image unavailable");
});

test("videos are never preloaded, and Save-Data turns preloading off", async ({ page, previews }) => {
	await open(page, previews, 1, "count=6&video&filename=ceremony.mp4");
	await page.waitForTimeout(400);
	expect(new Set(previews.requests)).toEqual(new Set([1]));

	previews.requests.length = 0;
	await page.addInitScript(() => Object.defineProperty(navigator, "connection", { value: { saveData: true } }));
	await open(page, previews, 10);
	await expectPhoto(page, 10);
	await page.waitForTimeout(400);
	expect(previews.requests).toEqual([10]);
	await page.keyboard.press("ArrowRight");
	await expectPhoto(page, 11);
	await page.keyboard.press("ArrowLeft");
	await expectPhoto(page, 10);
	expect(previews.requests).toEqual([10, 11]);
});
