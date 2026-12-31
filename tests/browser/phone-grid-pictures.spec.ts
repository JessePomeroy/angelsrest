import { expect, type Page, test } from "@playwright/test";

const pages = [
	{ name: "shop", url: "/?fixture=shop&responsive=1", pictures: ".catalog-columns img" },
	{
		name: "portfolio gallery",
		url: "/?fixture=content&kind=portfolio-page&responsive=1",
		pictures: ".image-grid img",
	},
];

async function answerCandidates(page: Page) {
	await page.route("**/*-candidates/*.svg", async (route) => {
		const size = Number(/-(\d+)\.svg/.exec(route.request().url())?.[1]);
		await route.fulfill({
			contentType: "image/svg+xml",
			body: `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"/>`,
		});
	});
}

for (const { name, url, pictures } of pages) {
	for (const [width, deviceScaleFactor, expected] of [
		[375, 2, 320],
		[390, 3, 320],
		[412, 3.5, 320],
		[440, 3, 320],
		[600, 2, 768],
	] as const) {
		test(`${name} grid at ${width}px and ${deviceScaleFactor}x loads the ${expected}px files`, async ({
			browser,
			baseURL,
		}) => {
			const context = await browser.newContext({
				baseURL,
				deviceScaleFactor,
				viewport: { width, height: 844 },
			});
			const page = await context.newPage();
			await answerCandidates(page);
			await page.goto(url);
			const first = page.locator(pictures).first();
			await first.evaluate((image: HTMLImageElement) => image.decode());
			expect(await first.evaluate((image: HTMLImageElement) => image.currentSrc)).toMatch(
				new RegExp(`-${expected}\\.svg$`),
			);
			// The picture still fills its column whatever file was chosen.
			const box = await first.boundingBox();
			expect(box?.width).toBeGreaterThan(150);
			await context.close();
		});
	}

	test(`turning a phone in the ${name} grid does not fetch the pictures again`, async ({
		browser,
		baseURL,
	}) => {
		const context = await browser.newContext({
			baseURL,
			deviceScaleFactor: 3,
			viewport: { width: 390, height: 844 },
		});
		const page = await context.newPage();
		const fetched: string[] = [];
		page.on("request", (request) => {
			const file = /-candidates\/.*-(\d+)\.svg/.exec(request.url());
			if (file) fetched.push(file[1]);
		});
		await answerCandidates(page);
		await page.goto(url);
		const first = page.locator(pictures).first();
		await first.evaluate((image: HTMLImageElement) => image.decode());
		await page.setViewportSize({ width: 844, height: 390 });
		await expect.poll(async () => (await first.boundingBox())?.width).toBeGreaterThan(230);
		// The browser chooses a file again shortly after the turn.
		await page.waitForTimeout(300);
		expect(new Set(fetched)).toEqual(new Set(["320"]));
		await context.close();
	});
}
