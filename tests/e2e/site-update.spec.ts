import { expect, type Page, test } from "@playwright/test";

/**
 * A tab that stays open while the site is updated: the scripts of its version are gone.
 * `documents` counts page loads. A page loaded after `update()` gets its scripts again.
 */
async function openTab(page: Page, path: string) {
	let missing = false;
	let documents = 0;
	await page.route(
		(url) => /\/nodes\/\d+\./.test(url.pathname),
		(route) => (missing ? route.fulfill({ status: 404 }) : route.fallback()),
	);
	await page.route("**/gallery/__data.json*", (route) =>
		route.fulfill({
			json: { type: "data", nodes: [null, { type: "data", data: [{ galleries: 1 }, []], uses: {} }] },
		}),
	);
	page.on("request", (request) => {
		if (!request.isNavigationRequest() || request.frame() !== page.mainFrame()) return;
		documents++;
		missing = false;
	});
	await page.goto(path);
	await page.waitForLoadState("networkidle");
	documents = 0;
	return {
		documents: () => documents,
		update: () => {
			missing = true;
		},
	};
}

const galleryLink = (page: Page) => page.getByRole("navigation").getByRole("link", { name: "Gallery" });
const missingFile = (page: Page) => page.waitForResponse((response) => response.status() === 404);

test("moving over a link after a site update keeps the page and its typed text", async ({ page }) => {
	const tab = await openTab(page, "/orders");
	const field = page.getByRole("textbox").first();
	await field.fill("half-written");
	tab.update();

	const failed = missingFile(page);
	await galleryLink(page).hover();
	await failed;
	// The old behavior reloaded as soon as the failure was handled.
	await page.waitForTimeout(500);
	expect(tab.documents()).toBe(0);
	await expect(field).toHaveValue("half-written");
});

test("following a link after a site update loads that page once", async ({ page }) => {
	const tab = await openTab(page, "/orders");
	tab.update();
	await galleryLink(page).click();
	await expect(page).toHaveURL("/gallery");
	await page.waitForLoadState("networkidle");
	expect(tab.documents()).toBe(1);
});

test("a page whose scripts stay missing does not reload forever", async ({ page }) => {
	let documents = 0;
	await page.route(
		(url) => /\/nodes\/\d+\./.test(url.pathname),
		(route) => route.fulfill({ status: 404 }),
	);
	page.on("request", (request) => {
		if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents++;
	});
	await page.goto("/orders", { waitUntil: "commit" });
	await expect.poll(() => documents).toBe(2);
	await page.waitForTimeout(1_500);
	expect(documents).toBe(2);
});
