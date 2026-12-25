import { expect, type Page, test } from "@playwright/test";

const asset = (last: number) =>
	`https://media.angelsrest.online/sites/angelsrest.online/web/10000000-0000-4000-8000-${String(last).padStart(12, "0")}`;
const widths = new Map([["thumb.webp", 320], ["card.webp", 768], ["display-2560.webp", 2560]]);

/** Serves landscape test pictures and records which files the cart asks for. */
async function serveMedia(page: Page, missing: string[] = []) {
	const requests: string[] = [];
	await page.route("https://media.angelsrest.online/**", async (route) => {
		const file = route.request().url().split("/").pop()!;
		requests.push(file);
		const width = widths.get(file)!;
		await (missing.includes(file)
			? route.fulfill({ status: 404 })
			: route.fulfill({
					contentType: "image/svg+xml",
					body: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${(width * 2) / 3}"/>`,
				}));
	});
	return requests;
}

async function openSavedCart(page: Page, kind: string, lines: Record<string, unknown>[]) {
	const items = lines.map((line, index) => ({
		id: `saved-${index}`, productSlug: `saved-${index}`, type: "print",
		title: `Saved ${index}`, quantity: 1, unitPriceCents: 2500, ...line,
	}));
	await page.addInitScript((value) => {
		localStorage.setItem("angelsrest:cart:v3", JSON.stringify({ items: value, updatedAt: new Date().toISOString() }));
	}, items);
	await page.goto(`/?fixture=cart-css&kind=${kind}`);
	if (kind === "drawer") await page.getByRole("button", { name: "Open cart fixture" }).click();
	await expect(page.locator(".cart-line")).toHaveCount(lines.length);
}

const loadedWidth = (image: HTMLImageElement) => (image.complete ? image.naturalWidth : 0);

for (const deviceScaleFactor of [1, 2, 3]) {
	test.describe(`at ${deviceScaleFactor}x`, () => {
		test.use({ deviceScaleFactor });

		for (const kind of ["page", "drawer"]) {
			test(`${kind} loads small pictures for carts saved with the full-size file`, async ({ page }) => {
				const requests = await serveMedia(page);
				const original = `${asset(1)}/display-2560.webp`;
				await openSavedCart(page, kind, [
					{ imageUrl: original },
					{ type: "set", imageUrl: `${asset(2)}/card.webp`, imageUrls: [`${asset(3)}/display-2560.webp`] },
				]);
				for (const image of await page.locator(".product-image").all())
					await expect.poll(() => image.evaluate(loadedWidth)).toBeGreaterThan(0);

				expect(requests).toEqual(["thumb.webp", "thumb.webp"]);
				// Sharp means the file has at least one pixel per screen pixel.
				const drawn = await page.locator(".product-image").first().evaluate((image) => image.clientWidth);
				expect(drawn * deviceScaleFactor).toBeLessThanOrEqual(320);

				await page.getByRole("button", { name: "Increase quantity" }).first().click();
				const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("angelsrest:cart:v3")!).items);
				expect(saved[0]).toMatchObject({ imageUrl: original, quantity: 2 });
				expect(requests).toHaveLength(2);
			});
		}
	});
}

for (const kind of ["page", "drawer"]) {
	test(`${kind} falls back to the saved file once when the small ones are missing`, async ({ page }) => {
		const requests = await serveMedia(page, ["thumb.webp", "card.webp"]);
		const original = `${asset(1)}/display-2560.webp`;
		await openSavedCart(page, kind, [{ imageUrl: original }]);
		const image = page.locator(".product-image");
		await expect(image).toHaveJSProperty("currentSrc", original);
		await expect.poll(() => image.evaluate(loadedWidth)).toBeGreaterThan(0);
		expect(requests).toHaveLength(2);
		expect(requests[1]).toBe("display-2560.webp");
	});

	test(`${kind} stops after one try when the saved file is missing too`, async ({ page }) => {
		const requests = await serveMedia(page, ["thumb.webp", "card.webp", "display-2560.webp"]);
		await openSavedCart(page, kind, [{ imageUrl: `${asset(1)}/display-2560.webp` }]);
		await expect.poll(() => requests.length).toBe(2);
		await page.waitForTimeout(300);
		expect(requests).toHaveLength(2);
	});

	test(`${kind} leaves other image addresses untouched`, async ({ page }) => {
		const imageUrl = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='40' height='30'/%3E";
		await openSavedCart(page, kind, [{ imageUrl }]);
		const image = page.locator(".product-image");
		await expect(image).toHaveAttribute("src", imageUrl);
		await expect(image).not.toHaveAttribute("srcset");
		await expect(image).not.toHaveAttribute("sizes");
	});
}
