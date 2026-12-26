import { expect, test } from "@playwright/test";
import { publicAssets } from "../../src/lib/config/publicAssets";

test("public HTML cache is applied through the server hook, not to query or private responses", async ({
	request,
}, testInfo) => {
	test.skip(testInfo.project.name !== "chromium", "Response headers do not depend on the browser");
	for (const path of ["/", "/gallery", "/blog"]) {
		const response = await request.get(path);
		expect(response.status()).toBe(200);
		expect(response.headers()["vercel-cdn-cache-control"]).toBe("public, s-maxage=60");
	}
	for (const path of ["/?preview=true", "/shop", "/orders"]) {
		const response = await request.get(path);
		expect(response.headers()["vercel-cdn-cache-control"]).toBeUndefined();
	}
	const cookieResponse = await request.get("/", { headers: { cookie: "fixture=1" } });
	expect(cookieResponse.headers()["vercel-cdn-cache-control"]).toBeUndefined();
});

test("a browser may briefly keep public page data, but never errors, shop data or a full refresh", async ({
	request,
}) => {
	const data = async (path: string, nodes = "01") =>
		(await request.get(`${path}/__data.json?x-sveltekit-invalidated=${nodes}`)).headers()[
			"cache-control"
		];
	for (const path of ["/gallery", "/blog"]) {
		expect(await data(path)).toBe("private, max-age=60");
		expect(await data(path, "11")).toBe("private, no-store");
	}
	for (const path of ["/blog/no-such-post-fixture", "/shop", "/about"]) {
		expect(await data(path)).toBe("private, no-store");
	}
});

test("public image references use the media host and the old social URL redirects without a body", async ({
	page,
	request,
}) => {
	await page.goto("/");
	await expect(page.locator(".hero-image img")).toHaveAttribute("src", publicAssets.hero);
	await expect(
		page.locator(`meta[property="og:image"][content="${publicAssets.openGraph}"]`),
	).toHaveCount(1);
	for (const url of await page
		.locator('meta[property="og:image"]')
		.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("content")))) {
		expect(url).toMatch(/^https:\/\/media\.angelsrest\.online\//);
	}
	await expect
		.poll(() =>
			page.locator(".hero-image img").evaluate((img: HTMLImageElement) => img.naturalWidth),
		)
		.toBeGreaterThan(0);
	const response = await request.get("/og-image.png", { maxRedirects: 0 });
	expect(response.status()).toBe(307);
	expect(response.headers().location).toBe(publicAssets.openGraph);
	expect((await response.body()).length).toBe(0);
});

test.describe("low-density mobile hero", () => {
	test.use({ viewport: { width: 412, height: 823 }, deviceScaleFactor: 1 });
	test("reserves space before its selected image loads", async ({ page }) => {
		const requested: string[] = [];
		const gate = Promise.withResolvers<void>();
		await page.route("https://media.angelsrest.online/**/site/clouds2-*.gif", async (route) => {
			requested.push(route.request().url());
			await gate.promise;
			await route.continue();
		});
		try {
			await page.goto("/", { waitUntil: "domcontentloaded" });
			const hero = page.locator(".hero-image img");
			await expect(hero).toHaveAttribute("width", "800");
			await expect(hero).toHaveAttribute("height", "420");
			await expect(hero).toHaveAttribute("fetchpriority", "high");
			await expect.poll(() => requested).toEqual([publicAssets.heroSmall]);
			const before = await hero.boundingBox();
			expect(before?.width).toBeCloseTo(380, 0);
			expect(before?.height).toBeCloseTo(199.5, 0);
			gate.resolve();
			await expect
				.poll(() => hero.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0))
				.toBe(true);
			const after = await hero.boundingBox();
			expect(after?.width).toBe(before?.width);
			expect(after?.height).toBe(before?.height);
			await expect(hero).toHaveJSProperty("currentSrc", publicAssets.heroSmall);
		} finally {
			gate.resolve();
		}
	});
});

test.describe("high-density mobile hero", () => {
	test.use({ viewport: { width: 412, height: 823 }, deviceScaleFactor: 2 });
	test("retains the original resolution instead of enlarging the small variant", async ({ page }) => {
		await page.goto("/");
		await expect(page.locator(".hero-image img")).toHaveJSProperty("currentSrc", publicAssets.hero);
	});
});
