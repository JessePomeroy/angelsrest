import { expect, type Page, test } from "@playwright/test";

const updating = "This page updates by itself when they are ready.";
const manual = "Refresh this page or look up your order for help.";
const notYet = { type: "success", data: null };
const saved = (fulfillment: string, downloadItems: number[] = []) => ({ type: "success", data: { fulfillment, downloadItems } });

/** Answers each check in turn (null drops the connection), repeating the last answer. */
async function answerChecks(page: Page, ...replies: (object | null)[]) {
	const checks: { url: string; body: string | null }[] = [];
	await page.route((url) => url.search === "?/fulfillment", async (route) => {
		const request = route.request();
		const reply = replies[Math.min(checks.length, replies.length - 1)];
		checks.push({ url: request.url(), body: request.postData() });
		if (reply) await route.fulfill({ json: reply });
		else await route.abort("connectionfailed");
	});
	return checks;
}

/** Everything the page's live regions say after it is first shown. */
async function recordStatus(page: Page) {
	await page.evaluate(() => {
		const said: string[] = [];
		const regions = new Map([...document.querySelectorAll("[role=status]")].map((region) => [region, region.textContent]));
		new MutationObserver(() => {
			for (const [region, before] of regions) {
				const now = region.textContent;
				if (region.isConnected && now !== before && now) said.push(now.trim());
				regions.set(region, now);
			}
		}).observe(document.body, { subtree: true, childList: true, characterData: true });
		Object.assign(window, { said });
	});
	return () => page.evaluate(() => (window as unknown as { said: string[] }).said);
}

test("a late order fills in its downloads by itself and is announced once", async ({ page }) => {
	const checks = await answerChecks(page, notYet, saved("digital", [0]));
	await page.goto("/?fixture=checkout-css&kind=pending");
	await expect(page.getByText(updating)).toBeVisible();
	await expect(page.getByRole("link", { name: "refresh order details" })).toBeVisible();
	const said = await recordStatus(page);

	await expect(page.getByRole("link", { name: "download now" })).toHaveAttribute("href", "/api/download?session_id=cs_fixture&item=0");
	await expect(page.getByText(updating)).toHaveCount(0);
	await expect(page.getByRole("link", { name: "refresh order details" })).toHaveCount(0);
	await expect(page.getByText("buyer@example.invalid", { exact: true })).toBeVisible();
	expect(await said()).toEqual(["Your downloads are ready."]);
	expect(checks).toHaveLength(2);
	for (const check of checks) {
		expect(check.url).not.toContain("cs_fixture");
		expect(check.body).toBe("session_id=cs_fixture");
	}
});

test("a late print order with two equally named items shows its address", async ({ page }) => {
	await answerChecks(page, saved("physical"));
	await page.goto("/?fixture=checkout-css&kind=pending-twins");
	await expect(page.getByText("Fixture photograph", { exact: true })).toHaveCount(2);
	const said = await recordStatus(page);
	await expect(page.getByText("1 Fixture Way", { exact: true })).toBeVisible();
	await expect(page.getByText(/Made-to-order prints/)).toBeVisible();
	expect(await said()).toEqual(["Your order details are ready."]);
});

test("a late refunded order offers no download and is announced once", async ({ page }) => {
	await answerChecks(page, saved("unavailable"));
	await page.goto("/?fixture=checkout-css&kind=pending");
	await expect(page.getByText(updating)).toBeVisible();
	const said = await recordStatus(page);
	await expect(page.getByText(/downloads are unavailable/)).toBeVisible();
	await expect(page.locator('a[href^="/api/download"]')).toHaveCount(0);
	expect(await said()).toEqual([expect.stringContaining("downloads are unavailable")]);
});

test("a dropped connection keeps the page and the next check still works", async ({ page }) => {
	const checks = await answerChecks(page, null, null, saved("digital", [0]));
	await page.goto("/?fixture=checkout-css&kind=pending");
	await expect.poll(() => checks.length).toBe(2);
	await expect(page.getByText(updating)).toBeVisible();
	await expect(page.getByText("$75.00", { exact: true })).toBeVisible();
	await expect(page.getByRole("link", { name: "download now" })).toBeVisible();
});

test("stopping without an order restores the manual text without moving the page", async ({ page }) => {
	for (const width of [320, 390, 768, 1280]) {
		await page.unrouteAll();
		await page.setViewportSize({ width, height: 852 });
		await answerChecks(page, { type: "failure", status: 403 });
		await page.goto("/?fixture=checkout-css&kind=pending");
		await expect(page.getByText(updating)).toBeVisible();
		await page.evaluate(() => document.fonts.ready);
		const links = page.locator(".actions");
		const before = await links.boundingBox();
		await expect(page.getByText(manual)).toBeVisible();
		await expect(page.getByRole("link", { name: "refresh order details" })).toBeVisible();
		expect(await links.boundingBox()).toEqual(before);
	}
});

test("orders that are not waiting to be saved are never checked", async ({ page }) => {
	const checks = await answerChecks(page, notYet);
	for (const kind of ["physical", "digital", "mixed", "unavailable", "unpaid", "shared", "basic"]) {
		await page.goto(`/?fixture=checkout-css&kind=${kind}`);
		await expect(page.getByRole("heading", { name: "Thank you for your order!" })).toBeVisible();
		await page.waitForTimeout(1_300);
		await expect(page.getByText(updating)).toHaveCount(0);
	}
	expect(checks).toEqual([]);
});
