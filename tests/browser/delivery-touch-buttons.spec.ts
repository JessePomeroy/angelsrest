import { devices, expect, test } from "@playwright/test";

for (const [name, viewport] of [
	["phone", { width: 390, height: 844 }],
	["tablet", { width: 1180, height: 820 }],
] as const) {
	test(`a ${name} shows the heart and select buttons without hover, and one tap starts the save`, async ({
		browser,
		browserName,
		baseURL,
	}) => {
		test.skip(browserName === "firefox", "Firefox has no touch emulation");
		const device = browserName === "webkit" ? devices["iPhone 13"] : devices["Pixel 7"];
		const { defaultBrowserType: _, ...touch } = device;
		const context = await browser.newContext({ ...touch, baseURL, viewport });
		const page = await context.newPage();
		await page.goto("/?fixture=delivery-downloads&hold-favorites");
		const cell = page.locator(".grid-cell").nth(2);
		await expect(cell.locator(".fav-btn")).toHaveAccessibleName("Add to favorites");
		const heart = cell.locator(".fav-btn");
		await expect(heart).toHaveCSS("opacity", "1");
		await expect(cell.locator(".select-photo")).toHaveCSS("opacity", "1");

		await heart.tap();
		await expect(heart).toBeDisabled();
		expect(await page.evaluate(() => Reflect.get(window, "galleryFixture").heldFavorites)).toBe(1);
		await expect(page.getByRole("dialog")).toHaveCount(0);
		await context.close();
	});
}

test("a mouse still reveals the buttons on hover only", async ({ page }) => {
	await page.goto("/?fixture=delivery-downloads");
	test.skip(await page.evaluate(() => matchMedia("(hover: none)").matches), "Needs a mouse");
	const cell = page.locator(".grid-cell").nth(2);
	await expect(cell.locator(".fav-btn")).toHaveCSS("opacity", "0");
	await cell.hover();
	await expect(cell.locator(".fav-btn")).toHaveCSS("opacity", "1");
	await expect(cell.locator(".select-photo")).toHaveCSS("opacity", "1");
});
