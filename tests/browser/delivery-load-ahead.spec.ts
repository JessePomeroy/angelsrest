import { expect, type Page, test } from "@playwright/test";

// The next page of a delivery gallery loads while the visitor scrolls towards it. These tests cover
// when that may happen, and that nothing the visitor is looking at or focused on moves when it does.
const gallery = (count: number, options = "") => `/?fixture=delivery-downloads&count=${count}&paged${options}`;
const cells = (page: Page) => page.locator(".grid-cell");
const showMore = (page: Page) => page.getByRole("button", { name: "Show more", exact: true });
const requests = (page: Page) => page.evaluate(() => Reflect.get(window, "galleryPageRequests").length as number);
const settle = (page: Page) => page.waitForTimeout(250);
const heldPages = (page: Page) => page.evaluate(() => Reflect.get(window, "galleryFixture").heldPages as number);
const releasePage = (page: Page, fail = false) => page.evaluate((fail) => Reflect.get(window, "galleryFixture").releasePage(fail), fail);

/** Moves the end of the loaded photos to `screens` below the bottom of the screen. */
async function scrollToWithin(page: Page, screens: number) {
	await page.evaluate((screens) => {
		const end = document.querySelector(".gallery-pagination")?.getBoundingClientRect().top ?? 0;
		window.scrollBy(0, end - innerHeight * (1 + screens));
	}, screens);
}

/** Scrolls down a little less than a screen at a time until the page ends. */
async function scrollToEnd(page: Page) {
	await page.evaluate(async () => {
		for (;;) {
			const before = window.scrollY;
			window.scrollBy(0, innerHeight * 0.8);
			await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
			if (window.scrollY === before) return;
		}
	});
}

/** Holds the first page that loads ahead, with the end of the photos one screen away. */
async function startLoadingAhead(page: Page, count = 400) {
	await page.goto(gallery(count, "&hold-pages"));
	await expect(cells(page)).toHaveCount(48);
	await scrollToWithin(page, 1);
	await expect.poll(() => heldPages(page)).toBe(1);
}

test("scrolling through a gallery never meets the button", async ({ page }) => {
	test.setTimeout(60_000);
	await page.goto(gallery(250));
	await expect(cells(page)).toHaveCount(48);
	await scrollToEnd(page);
	await expect(cells(page)).toHaveCount(250);
	await expect(showMore(page)).toHaveCount(0);
	expect(await requests(page)).toBe(5);
	const labels = await cells(page).locator(".image-btn").evaluateAll((all) => all.map((cell) => cell.getAttribute("aria-label")));
	expect(new Set(labels).size).toBe(250);
});

test("nothing loads until the visitor scrolls, even on a very tall screen", async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 2560 });
	await page.goto(gallery(400));
	await expect(cells(page)).toHaveCount(48);
	await settle(page);
	expect(await requests(page)).toBe(0);
	await page.evaluate(() => window.scrollBy(0, 40));
	await expect.poll(() => requests(page)).toBeGreaterThan(0);
});

test("a page loaded ahead moves neither focus nor scroll and is not announced", async ({ page }) => {
	await startLoadingAhead(page);
	const photo = page.getByRole("button", { name: "View item 30 of 400", exact: true });
	await photo.evaluate((button: HTMLElement) => button.focus({ preventScroll: true }));
	const position = () => page.evaluate(() => [window.scrollY, document.activeElement?.getBoundingClientRect().top]);
	const before = await position();
	await expect(showMore(page)).toBeEnabled();
	await releasePage(page);
	await expect(cells(page)).toHaveCount(96);
	await expect(photo).toBeFocused();
	expect(await position()).toEqual(before);
	const status = page.locator(".gallery-pagination p");
	await expect(status).toHaveText("Showing 96 of 400");
	await expect(status).toHaveAttribute("aria-live", "off");

	await showMore(page).click();
	await expect.poll(() => heldPages(page)).toBe(1);
	await expect(status).toHaveAttribute("aria-live", "polite");
	await releasePage(page);
	await expect(status).toHaveText("Showing 144 of 400");
	await expect(page.getByRole("button", { name: "View item 97 of 400", exact: true })).toBeFocused();
});

test("a page that arrives once the end is on screen waits for the button", async ({ page }) => {
	await startLoadingAhead(page);
	await showMore(page).scrollIntoViewIfNeeded();
	const place = await showMore(page).boundingBox();
	await releasePage(page);
	await settle(page);
	await expect(cells(page)).toHaveCount(48);
	expect(await showMore(page).boundingBox()).toEqual(place);
	await showMore(page).click();
	await expect(cells(page)).toHaveCount(96);
	await expect(page.getByRole("button", { name: "View item 49 of 400", exact: true })).toBeFocused();
	expect(await requests(page)).toBe(1);
});

test("the button joins a page that is already loading", async ({ page }) => {
	await startLoadingAhead(page);
	await showMore(page).click();
	await expect(page.getByRole("button", { name: "Loading...", exact: true })).toBeDisabled();
	await releasePage(page);
	await expect(cells(page)).toHaveCount(96);
	await expect(page.getByRole("button", { name: "View item 49 of 400", exact: true })).toBeFocused();
	expect(await requests(page)).toBe(1);
});

test("a failed page is never retried by scrolling; the button retries it", async ({ page }) => {
	await startLoadingAhead(page);
	const wander = async () => {
		for (const screens of [4, 1, 2, 0.5, 4, 1]) {
			await scrollToWithin(page, screens);
			await page.waitForTimeout(60);
		}
	};
	await wander();
	expect(await requests(page)).toBe(1);
	await releasePage(page, true);
	await expect(page.getByRole("alert")).toHaveCount(0);
	await wander();
	expect(await requests(page)).toBe(1);

	await showMore(page).click();
	await expect.poll(() => heldPages(page)).toBe(1);
	await releasePage(page, true);
	await expect(page.getByRole("alert")).toContainText("Couldn't load more");
	await wander();
	expect(await requests(page)).toBe(2);

	await showMore(page).click();
	await expect.poll(() => heldPages(page)).toBe(1);
	await releasePage(page);
	await expect(cells(page)).toHaveCount(96);
	await expect(page.getByRole("alert")).toHaveCount(0);
	await scrollToWithin(page, 1);
	await expect.poll(() => requests(page)).toBe(4);
});

test("the button takes over after ten pages, and a press allows ten more", async ({ page }) => {
	test.setTimeout(60_000);
	await page.goto(gallery(600));
	await expect(cells(page)).toHaveCount(48);
	await scrollToEnd(page);
	await expect(showMore(page)).toBeInViewport();
	await expect(cells(page)).toHaveCount(528);
	await showMore(page).click();
	await expect(page.getByRole("button", { name: "View item 529 of 600", exact: true })).toBeFocused();
	await scrollToEnd(page);
	await expect(cells(page)).toHaveCount(600);
	await expect(showMore(page)).toHaveCount(0);
});

test("jumping straight to the end loads nothing", async ({ page }) => {
	await page.goto(gallery(400));
	await expect(cells(page)).toHaveCount(48);
	await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
	await expect(showMore(page)).toBeInViewport();
	await settle(page);
	expect(await requests(page)).toBe(0);
	await expect(cells(page)).toHaveCount(48);
});

for (const key of ["End", "Meta+ArrowDown", "Tab"]) {
	test(`${key} leaves the next page to the button until it is pressed`, async ({ page }) => {
		await page.goto(gallery(400));
		await expect(cells(page)).toHaveCount(48);
		await page.keyboard.press(key);
		await scrollToEnd(page);
		await settle(page);
		expect(await requests(page)).toBe(0);
		await showMore(page).click();
		await expect(cells(page)).toHaveCount(96);
		await scrollToWithin(page, 1);
		await expect(cells(page)).toHaveCount(144);
	});
}

test("reduced data loads pages only from the button", async ({ page }) => {
	await page.addInitScript(() => {
		Object.defineProperty(navigator, "connection", { configurable: true, value: { saveData: true } });
	});
	await page.goto(gallery(110));
	await expect(cells(page)).toHaveCount(48);
	await scrollToEnd(page);
	await settle(page);
	expect(await requests(page)).toBe(0);
	await showMore(page).click();
	await expect(cells(page)).toHaveCount(96);
});

test("selections cover photos loaded ahead, in the grid and in the list", async ({ page }) => {
	await page.goto(gallery(400));
	await page.getByRole("button", { name: "select all", exact: true }).click();
	await page.locator(".grid-cell .select-photo").first().click();
	await scrollToWithin(page, 1);
	await expect(cells(page)).toHaveCount(96);
	const checked = page.locator(".select-photo.selected");
	await expect(checked).toHaveCount(95);
	await page.getByRole("button", { name: "list", exact: true }).click();
	await expect(page.locator(".list-row")).toHaveCount(96);
	await scrollToWithin(page, 1);
	await expect(page.locator(".list-row")).toHaveCount(144);
	await expect(page.locator(".list-row").last().getByRole("checkbox")).toBeChecked();
	await expect(page.getByRole("button", { name: "download selected (399)", exact: true })).toBeEnabled();
});

test("the lightbox crosses into a page that is already loading ahead", async ({ page }) => {
	await startLoadingAhead(page);
	await page.getByRole("button", { name: "View item 48 of 400", exact: true }).click();
	await page.getByRole("button", { name: "Next image", exact: true }).click();
	await releasePage(page);
	await expect(page.locator(".lightbox-counter")).toHaveText("49 / 400");
	expect(await requests(page)).toBe(1);
	await page.keyboard.press("Escape");
	await expect(page.locator(".lightbox")).toHaveCount(0);
	// The page already in memory appears on the way down, without another request.
	await scrollToWithin(page, 1.5);
	await settle(page);
	await expect(cells(page)).toHaveCount(48);
	await scrollToWithin(page, 1);
	await expect(cells(page)).toHaveCount(96);
	expect(await requests(page)).toBe(1);
});

test("a page loading ahead never reaches the gallery that replaced it", async ({ page }) => {
	await startLoadingAhead(page);
	await page.evaluate(() => Reflect.get(window, "galleryFixture").replace("b"));
	await expect(page.getByRole("heading", { name: "Replacement gallery" })).toBeVisible();
	await releasePage(page);
	await settle(page);
	await expect(cells(page)).toHaveCount(48);
	await expect(page.locator(".image-filename").last()).toHaveText("replacement-48.jpg");
	await scrollToEnd(page);
	await expect(cells(page)).toHaveCount(60);
	expect(await requests(page)).toBe(1);
});
