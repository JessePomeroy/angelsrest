import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, type Page, test } from "@playwright/test";

// Someone who leaves a delivery gallery and returns finds the photo, view and selection they left.
// The fixture stores and restores the place in SvelteKit's order; `large-pages` answers like the backend.
const gallery = (count: number, options = "") =>
	`/?fixture=delivery-downloads&count=${count}&paged&numbered&large-pages&one-call-selections${options}`;
const photos = (page: Page) => page.locator(".grid-cell, .list-row");
const selected = (page: Page, count: number) => page.getByRole("button", { name: `download selected (${count})`, exact: true });
const requests = (page: Page) => page.evaluate(() => Reflect.get(window, "galleryPageRequests") as Array<{ selection?: { kind: string } }>);
const leave = (page: Page) => page.evaluate(() => Reflect.get(window, "galleryFixture").leave() as string);
const comeBack = (page: Page, change: { deleted?: number[]; place?: unknown } = {}) =>
	page.evaluate((change) => Reflect.get(window, "galleryFixture").comeBack(change), change);
const heldPages = (page: Page) => page.evaluate(() => Reflect.get(window, "galleryFixture").heldPages as number);
const releasePage = (page: Page, fail = false) => page.evaluate((fail) => Reflect.get(window, "galleryFixture").releasePage(fail), fail);
const settle = (page: Page) => page.waitForTimeout(300);
/** The first photo on screen and where it is. */
const place = (page: Page) => page.evaluate(() => {
	const first = [...document.querySelectorAll(".grid-cell, .list-row")].find((photo) => photo.getBoundingClientRect().bottom > 0);
	return { name: first?.querySelector(".image-filename, .list-filename")?.textContent, top: Math.round(first?.getBoundingClientRect().top ?? 0) };
});

/** Browsers round a scroll position to whole pixels, so a few pixels may differ. */
async function expectPlace(page: Page, before: Awaited<ReturnType<typeof place>>) {
	await expect.poll(async () => (await place(page)).name).toBe(before.name);
	expect((await place(page)).top).toBeCloseTo(before.top, -1);
}
const topOf = (page: Page, number: number) => page.evaluate((number) => {
	const photo = document.querySelectorAll(".grid-cell, .list-row")[number - 1];
	return photo ? Math.round(photo.getBoundingClientRect().top) : null;
}, number);

/** Loads photos up to `number` and scrolls it to just above the top of the screen. */
async function goTo(page: Page, number: number) {
	await page.evaluate(async (number) => {
		const all = () => document.querySelectorAll(".grid-cell, .list-row");
		while (all().length < number + 24) {
			const button = [...document.querySelectorAll("button")].find((button) => button.textContent === "Show more");
			if (button && !button.disabled) button.click();
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
		// Leave no focus behind from the button.
		(document.activeElement as HTMLElement | null)?.blur();
		window.scrollBy(0, all()[number - 1].getBoundingClientRect().top + 15);
		await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
	}, number);
}
const select = (page: Page, numbers: number[]) => page.evaluate((numbers) => {
	const boxes = document.querySelectorAll<HTMLInputElement>(".grid-cell input, .list-row input");
	for (const number of numbers) boxes[number - 1].click();
}, numbers);
const at = (number: number) => ({ view: "grid", selection: { kind: "selected", ids: [] }, photo: { id: "deleted", index: number - 1, top: -15 } });

for (const view of ["grid", "list"]) {
	test(`coming back finds the same photo and selection in the ${view}`, async ({ page }) => {
		await page.goto(gallery(1000));
		await page.getByRole("button", { name: view, exact: true }).click();
		await goTo(page, 300);
		await select(page, [100, 299, 301]);
		const before = await place(page);
		const kept = await leave(page);
		await expect(photos(page)).toHaveCount(0);
		await comeBack(page);
		await expectPlace(page, before);
		await expect(selected(page, 3)).toBeEnabled();
		await expect(page.getByRole("button", { name: view, exact: true })).toHaveAttribute("aria-pressed", "true");
		await expect(photos(page).nth(298).getByRole("checkbox")).toBeChecked();
		expect(await requests(page)).toHaveLength(1);
		// Nothing is read out and no focus is taken.
		await expect(page.locator(".gallery-pagination p")).toHaveAttribute("aria-live", "off");
		await expect(page.locator("body")).toBeFocused();
		// It stays readable in the browser: no link, access grant, address or name.
		expect(kept).not.toMatch(/fixture-token|fixture-grant|http|\.jpg|photo-\d|Fixture/);
	});
}

test("a place near the top needs no request and moves nothing", async ({ page }) => {
	await page.goto(gallery(1000));
	await goTo(page, 20);
	const before = await place(page);
	await leave(page);
	await comeBack(page);
	await expectPlace(page, before);
	await settle(page);
	await expectPlace(page, before);
	// Photos may load ahead as after any scroll, but none are fetched to find the place.
	expect((await requests(page)).filter((request) => request.selection)).toEqual([]);
});

test("above the photos only the view returns", async ({ page }) => {
	await page.goto(gallery(1000));
	await page.getByRole("button", { name: "list", exact: true }).click();
	await page.evaluate(() => window.scrollTo(0, 40));
	expect(JSON.parse(await leave(page))[0].photo).toBeNull();
	await comeBack(page);
	await expect(page.locator(".list-row")).toHaveCount(48);
	await settle(page);
	expect(await page.evaluate(() => window.scrollY)).toBe(40);
});

test("a list shorter than the grid it replaces does not stop the return", async ({ page }) => {
	await page.setViewportSize({ width: 820, height: 700 });
	await page.goto(gallery(1000, "&hold-pages"));
	const height = () => page.evaluate(() => document.documentElement.scrollHeight);
	const grid = await height();
	await page.getByRole("button", { name: "list", exact: true }).click();
	expect(grid - await height()).toBeGreaterThan(200);
	await leave(page);
	await comeBack(page, { place: { ...at(300), view: "list" } });
	await expect.poll(() => heldPages(page)).toBe(1);
	await releasePage(page);
	await expect.poll(() => topOf(page, 300)).toBeCloseTo(-15, -1);
	await leave(page);
	await comeBack(page, { place: { ...at(20), view: "list" } });
	await settle(page);
	expect(await topOf(page, 20)).toBeCloseTo(-15, -1);
});

const beginnings: Record<string, (page: Page) => Promise<unknown>> = {
	"scrolls up": (page) => page.evaluate(() => window.scrollBy(0, -innerHeight / 2)),
	"opens a photo": (page) => page.locator(".image-btn").last().click(),
	"selects a photo": (page) => select(page, [48]),
	"moves the focus": (page) => page.locator(".image-btn").last().evaluate((button: HTMLElement) => button.focus({ preventScroll: true })),
};
for (const [does, begin] of Object.entries(beginnings)) {
	test(`someone who ${does} first is not moved`, async ({ page }) => {
		await page.goto(gallery(1000, "&hold-pages"));
		await expect(photos(page)).toHaveCount(48);
		await leave(page);
		await comeBack(page, { place: { ...at(300), selection: { kind: "selected", ids: ["fixture-image-299"] } } });
		await expect(selected(page, 1)).toBeEnabled();
		await expect.poll(() => heldPages(page)).toBe(1);
		await begin(page);
		await settle(page);
		const y = await page.evaluate(() => window.scrollY);
		await releasePage(page);
		await settle(page);
		expect(await page.evaluate(() => window.scrollY)).toBe(y);
		await expect(photos(page)).toHaveCount(48);
		await expect(page.locator(".lightbox")).toHaveCount(does === "opens a photo" ? 1 : 0);
		await expect(selected(page, does === "selects a photo" ? 2 : 1)).toBeAttached();
	});
}

/** The middle of the last photo that is fully on screen. */
const lastPhotoOnScreen = (page: Page) => page.evaluate(() => {
	const cells = [...document.querySelectorAll(".grid-cell")];
	const last = cells.findLastIndex((cell) => cell.getBoundingClientRect().bottom < innerHeight);
	const { x, y, width, height } = cells[last].getBoundingClientRect();
	return { name: cells[last].querySelector(".image-filename")?.textContent ?? "", x: x + width / 2, y: y + height / 2 };
});

// A touch does not move the focus the way a mouse button does.
for (const [ends, does] of [["pointerup", "a tap leaves the page where it is"], ["pointercancel", "a scroll lets it return"]]) {
	test(`the page does not move under a finger, and ${does}`, async ({ page }) => {
		await page.goto(gallery(1000, "&hold-pages"));
		await leave(page);
		await comeBack(page, { place: at(300) });
		await expect.poll(() => heldPages(page)).toBe(1);
		await settle(page);
		const y = await page.evaluate(() => window.scrollY);
		const photo = page.locator(".image-btn").nth(47);
		await photo.dispatchEvent("pointerdown", { pointerType: "touch" });
		await releasePage(page);
		await expect.poll(() => photos(page).count()).toBeGreaterThan(300);
		await settle(page);
		expect(await page.evaluate(() => window.scrollY)).toBe(y);
		await photo.dispatchEvent(ends, { pointerType: "touch" });
		await settle(page);
		if (ends === "pointerup") expect(await page.evaluate(() => window.scrollY)).toBe(y);
		else await expect.poll(() => topOf(page, 300)).toBeCloseTo(-15, -1);
	});
}

test("a tap a slow phone handles after the page moved opens no other photo", async ({ page }) => {
	await page.goto(gallery(1000, "&hold-pages"));
	await leave(page);
	await comeBack(page, { place: at(300) });
	await expect.poll(() => heldPages(page)).toBe(1);
	const photo = await lastPhotoOnScreen(page);
	await page.evaluate(() => {
		const scrollBy = window.scrollBy.bind(window);
		window.scrollBy = (options) => {
			console.log("about to move");
			for (const start = performance.now(); performance.now() - start < 800; );
			scrollBy(options as ScrollToOptions);
		};
	});
	const aboutToMove = page.waitForEvent("console", (message) => message.text() === "about to move");
	const released = releasePage(page);
	await aboutToMove;
	await page.mouse.click(photo.x, photo.y);
	await released;
	await expect.poll(() => topOf(page, 300)).toBeCloseTo(-15, -1);
	await settle(page);
	await expect(page.locator(".lightbox")).toHaveCount(0);
	// The next tap counts again.
	await settle(page);
	const moved = await lastPhotoOnScreen(page);
	await page.mouse.click(moved.x, moved.y);
	await expect(page.locator(".lightbox-filename")).toHaveText(moved.name);
});

test("of two quick taps the second opens no other photo either, but the keyboard still works", async ({ page }) => {
	await page.goto(gallery(1000, "&hold-pages"));
	await leave(page);
	await comeBack(page, { place: at(300) });
	await expect.poll(() => heldPages(page)).toBe(1);
	const opened = page.evaluate(() => new Promise<boolean[]>((resolve) => {
		const scrollBy = window.scrollBy.bind(window);
		window.scrollBy = async (options) => {
			scrollBy(options as ScrollToOptions);
			const photo = document.querySelectorAll<HTMLElement>(".image-btn")[300];
			const isOpen = () => new Promise<boolean>((done) => setTimeout(() => done(document.querySelector(".lightbox") !== null)));
			// Chromium handles both presses first, then both clicks.
			for (const type of ["pointerdown", "pointerdown", "click", "click"])
				photo.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, detail: type === "click" ? 1 : 0 }));
			const byTaps = await isOpen();
			photo.click();
			resolve([byTaps, await isOpen()]);
		};
	}));
	await releasePage(page);
	expect(await opened).toEqual([false, true]);
});

for (const number of [48, 96]) {
	test(`photo ${number}, the last of its page, still gets to the top of the screen`, async ({ page }) => {
		await page.goto(gallery(1000));
		await leave(page);
		await comeBack(page, { place: at(number) });
		await expect.poll(() => topOf(page, number)).toBeCloseTo(-15, -1);
	});
}

test("a flick that cannot move the page does not stop the return", async ({ page }) => {
	await page.goto(gallery(1000, "&hold-pages"));
	await leave(page);
	await comeBack(page, { place: at(300) });
	await expect.poll(() => heldPages(page)).toBe(1);
	await page.evaluate(() => window.scrollBy(0, 600));
	await releasePage(page);
	await expect.poll(() => topOf(page, 300)).toBeCloseTo(-15, -1);
});

test("the button joins the photos already on their way", async ({ page }) => {
	await page.goto(gallery(1000, "&hold-pages"));
	await leave(page);
	await comeBack(page, { place: at(300) });
	await expect.poll(() => heldPages(page)).toBe(1);
	await page.getByRole("button", { name: "Show more", exact: true }).click();
	await releasePage(page);
	await expect(photos(page)).toHaveCount(96);
	await expect(page.getByRole("button", { name: "View item 49 of 1000", exact: true })).toBeFocused();
	expect(await requests(page)).toHaveLength(1);
});

test("leaving again before the photos are back keeps the place", async ({ page }) => {
	await page.goto(gallery(1000, "&hold-pages"));
	await leave(page);
	await comeBack(page, { place: at(300) });
	await expect.poll(() => heldPages(page)).toBe(1);
	expect(JSON.parse(await leave(page))[0]).toEqual(at(300));
	await comeBack(page);
	await expect.poll(() => heldPages(page)).toBe(2);
	await releasePage(page);
	await releasePage(page);
	await expect.poll(() => topOf(page, 300)).toBeCloseTo(-15, -1);
});

test("deleted photos are neither selected nor returned to", async ({ page }) => {
	await page.goto(gallery(1000));
	await goTo(page, 300);
	await select(page, [100, 299, 301]);
	await leave(page);
	await comeBack(page, { deleted: [299, 300, 301] });
	await expect(selected(page, 1)).toBeEnabled();
	const number = Number(/\d+/.exec((await place(page)).name ?? "")?.[0]);
	expect(number).toBeGreaterThanOrEqual(294);
	expect(number).toBeLessThanOrEqual(306);
});

test("deleted photos far down leave the count without loading the photos between", async ({ page }) => {
	await page.goto(gallery(1000));
	await goTo(page, 300);
	await select(page, [299, 300, 301]);
	await goTo(page, 20);
	await leave(page);
	await comeBack(page, { deleted: [300] });
	await expect(selected(page, 2)).toBeEnabled();
	expect(await photos(page).count()).toBeLessThanOrEqual(96);
});

test("a whole gallery stays whole, less the photos left out that still exist", async ({ page }) => {
	await page.goto(gallery(1000));
	await page.getByRole("button", { name: "select all", exact: true }).click();
	await select(page, [10, 11]);
	await expect(selected(page, 998)).toBeEnabled();
	await leave(page);
	await comeBack(page, { deleted: [10, 500] });
	await expect(selected(page, 997)).toBeEnabled();
	await leave(page);
	await comeBack(page);
	await expect(selected(page, 997)).toBeEnabled();
	await select(page, [10]);
	await expect(page.getByRole("button", { name: "download selected (998)", exact: true })).toBeEnabled();
	await expect(page.getByRole("button", { name: "clear selection", exact: true })).toBeEnabled();
});

test("a page that fails leaves what is loaded and the button", async ({ page }) => {
	await page.goto(gallery(1000, "&hold-pages"));
	await leave(page);
	await comeBack(page, { place: at(300) });
	await expect.poll(() => heldPages(page)).toBe(1);
	await releasePage(page, true);
	await expect(page.getByRole("alert")).toHaveCount(0);
	await expect(photos(page)).toHaveCount(48);
	const more = page.getByRole("button", { name: "Show more", exact: true });
	await expect(more).toBeInViewport();
	await more.click();
	await expect.poll(() => heldPages(page)).toBe(1);
	await releasePage(page);
	await expect(photos(page)).toHaveCount(96);
});

test("a place far down takes few requests, one at a time", async ({ page }) => {
	await page.goto(gallery(2000, "&hold-pages"));
	await leave(page);
	await comeBack(page, { place: at(1500) });
	for (let request = 1; request <= 3; request++) {
		await expect.poll(() => heldPages(page)).toBe(1);
		await releasePage(page);
	}
	await expect.poll(() => topOf(page, 1500), { timeout: 40_000 }).toBeCloseTo(-15, -1);
	expect(await requests(page)).toHaveLength(3);
	expect(await photos(page).count()).toBeLessThan(1600);
});

test("without downloads a place too far down ends at the last photos loaded", async ({ page }) => {
	await page.goto(gallery(1000, "&downloads=false"));
	await leave(page);
	await comeBack(page, { place: at(900) });
	await expect(photos(page)).toHaveCount(528);
	await expect(page.getByRole("button", { name: "Show more", exact: true })).toBeInViewport();
	const asked = await requests(page);
	expect(asked).toHaveLength(10);
	expect(asked.filter((request) => request.selection)).toEqual([]);
});

test("files that need another photo's picture are loaded the ordinary way", async ({ page }) => {
	await page.goto(gallery(1000, "&raw&filename=file.cr3"));
	await leave(page);
	await comeBack(page, { place: at(300) });
	await expect.poll(() => topOf(page, 300)).toBeCloseTo(-15, -1);
	const kinds = (await requests(page)).map((request) => request.selection?.kind ?? "ordinary");
	expect(kinds.slice(0, 7)).toEqual(["all", ...Array(6).fill("ordinary")]);
	expect(kinds.lastIndexOf("all")).toBe(0);
});

for (const view of ["grid", "list"]) {
	test(`the photos on screen load before those asked for earlier in the ${view}`, async ({ page }) => {
		// A real, slow server: the browser only decides what goes first when photos have to wait.
		// Chromium sometimes gets this right by itself; Firefox does not.
		const asked: number[] = [];
		const server = createServer((request, response) => {
			asked.push(Number(/(\d+)\.(jpg|svg)/.exec(request.url ?? "")?.[1]));
			setTimeout(() => {
				response.writeHead(200, { "Content-Type": "image/svg+xml", "Cache-Control": "no-store" });
				response.end('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"/>');
			}, 100);
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		try {
			const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
			await page.goto(gallery(1000, `&thumbs=${url}&worker=${url}`));
			await leave(page);
			asked.length = 0;
			await comeBack(page, { place: { ...at(300), view } });
			await expect.poll(() => asked.includes(300) && asked.includes(298)).toBe(true);
			expect(asked.indexOf(300)).toBeLessThan(asked.indexOf(298));
		} finally {
			server.closeAllConnections();
			server.close();
		}
	});
}

test("a turned phone finds the same photo", async ({ page }) => {
	await page.setViewportSize({ width: 420, height: 800 });
	await page.goto(gallery(1000));
	await goTo(page, 199);
	await leave(page);
	await page.setViewportSize({ width: 800, height: 420 });
	await comeBack(page);
	await expect(photos(page).nth(198)).toBeInViewport();
	const box = await photos(page).nth(198).boundingBox();
	expect(Math.abs(box?.y ?? 1000)).toBeLessThan(200);
});

test("photos keep loading ahead after the return", async ({ page }) => {
	await page.goto(gallery(1000));
	await leave(page);
	await comeBack(page, { place: at(300) });
	await expect.poll(() => topOf(page, 300)).toBeCloseTo(-15, -1);
	const shown = await photos(page).count();
	await page.evaluate(() => {
		const end = document.querySelector(".gallery-pagination")?.getBoundingClientRect().top ?? 0;
		window.scrollBy(0, end - innerHeight * 2);
	});
	await expect.poll(() => photos(page).count()).toBeGreaterThan(shown);
	await expect(page.getByRole("button", { name: "Show more", exact: true })).not.toBeInViewport();
});

test("leaving with a photo open returns to the gallery behind it", async ({ page }) => {
	await page.goto(gallery(1000));
	await goTo(page, 200);
	const before = await place(page);
	await photos(page).nth(200).locator(".image-btn").evaluate((button: HTMLElement) => button.click());
	await expect(page.locator(".lightbox")).toBeVisible();
	await leave(page);
	await comeBack(page);
	await expectPlace(page, before);
	await expect(page.locator(".lightbox")).toHaveCount(0);
});

test("a place never reaches the gallery that replaced it", async ({ page }) => {
	await page.goto(gallery(1000, "&hold-pages"));
	await leave(page);
	await comeBack(page, { place: { ...at(300), selection: { kind: "selected", ids: ["fixture-image-600"] } } });
	await expect.poll(() => heldPages(page)).toBe(1);
	await page.evaluate(() => Reflect.get(window, "galleryFixture").replace("b"));
	await expect(page.getByRole("heading", { name: "Replacement gallery" })).toBeVisible();
	const y = await page.evaluate(() => window.scrollY);
	await releasePage(page);
	await settle(page);
	await expect(photos(page)).toHaveCount(48);
	expect(await page.evaluate(() => window.scrollY)).toBe(y);
	await expect(selected(page, 0)).toBeDisabled();
	// Nothing more is asked about the gallery that was left.
	expect(await requests(page)).toHaveLength(1);
});
