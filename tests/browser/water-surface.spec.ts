import { expect, test, type Page } from "@playwright/test";

test.skip(({ isMobile }) => !isMobile, "The water belongs to the mobile navigation.");
// Software WebGL draws slowly, most of all on a busy machine.
test.describe.configure({ timeout: 60_000 });

const nav = (page: Page) => page.locator(".jelly-nav");
const sphere = (page: Page) => page.locator(".sphere");
const patiently = { timeout: 30_000 };

async function openNav(page: Page) {
	await sphere(page).tap();
	await expect(sphere(page)).toHaveAttribute("aria-expanded", "true");
}

const menuOpacity = (page: Page) => page.locator("#water-nav-links")
	.evaluate((links) => Number(getComputedStyle(links).opacity));

test.beforeEach(async ({ page }) => {
	await page.emulateMedia({ reducedMotion: "no-preference" });
});

test("the water arrives without a 3D library", async ({ page }) => {
	await page.goto("/?fixture=liquid-navigation");
	await expect(sphere(page)).toBeVisible();
	await page.evaluate(() => performance.clearResourceTimings());
	await openNav(page);
	await expect(nav(page)).toHaveClass(/rendered/, patiently);
	const bytes = await page.evaluate(() => performance.getEntriesByType("resource")
		.reduce((total, entry) => total + (entry as PerformanceResourceTiming).decodedBodySize, 0));
	expect(bytes).toBeGreaterThan(5_000);
	// Unminified, with its source map. The library alone was over a megabyte.
	expect(bytes).toBeLessThan(100_000);
});

// Recorded from the three.js renderer that drew this shader before, at points
// where neighboring pixels agree: [x, y] on the 320px canvas, then red, green,
// blue and alpha.
const recorded = {
	open: {
		dark: false,
		period: "golden",
		points: [[230, 198, 226, 225, 224, 235], [74, 100, 168, 167, 165, 182], [226, 114, 21, 22, 21, 52]],
	},
	closed: {
		dark: true,
		period: "night",
		points: [[154, 140, 224, 225, 226, 235], [150, 132, 177, 178, 180, 195], [174, 142, 40, 42, 44, 63]],
	},
};

for (const state of ["open", "closed"] as const) {
	test(`the ${state} water keeps its colors`, async ({ page }) => {
		const { dark, period, points } = recorded[state];
		await page.addInitScript(() => {
			const { getContext } = HTMLCanvasElement.prototype;
			Reflect.set(HTMLCanvasElement.prototype, "getContext", function (this: HTMLCanvasElement, type: string, options?: object) {
				return Reflect.apply(getContext, this, [type, { ...options, preserveDrawingBuffer: true }]);
			});
		});
		await page.clock.install({ time: 0 });
		await page.goto("/?fixture=liquid-navigation");
		await expect(sphere(page)).toBeVisible();
		await page.evaluate(({ dark, period }) => {
			document.documentElement.classList.toggle("dark", dark);
			document.documentElement.dataset.timePeriod = period;
		}, { dark, period });
		await page.clock.pauseAt(60_000);
		await sphere(page).press("Enter");
		await expect.poll(async () => {
			await page.clock.runFor(16);
			return nav(page).getAttribute("class");
		}, patiently).toMatch(/rendered/);
		if (state === "closed") await sphere(page).press("Enter");
		// The springs advance 50ms at most in each frame.
		for (let frame = 0; frame < 60; frame++) await page.clock.fastForward(50);
		await page.clock.pauseAt(120_000);
		await page.clock.runFor(16);
		const colors = await page.locator(".water-surface").evaluate((element, points) => {
			const canvas = element as HTMLCanvasElement;
			const gl = canvas.getContext("webgl2");
			const color = new Uint8Array(4);
			return points.map(([x, y]) => {
				const scale = canvas.width / 320;
				gl?.readPixels(x * scale, canvas.height - 1 - y * scale, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, color);
				return [...color];
			});
		}, points.map(([x, y]) => [x, y]));
		points.forEach(([x, y, ...expected], index) => {
			const difference = Math.max(...expected.map((value, channel) => Math.abs(value - colors[index][channel])));
			expect(difference, `at ${x}, ${y}: expected ${expected}, drew ${colors[index]}`).toBeLessThanOrEqual(3);
		});
	});
}

/** Reports the shader as unfinished for as long as `window.compiling` is true. */
async function holdCompletion(page: Page) {
	await page.addInitScript(() => {
		const COMPLETION_STATUS_KHR = 0x91b1;
		const { getExtension, getProgramParameter } = WebGL2RenderingContext.prototype;
		Reflect.set(window, "compiling", true);
		Reflect.set(WebGL2RenderingContext.prototype, "getExtension", function (this: WebGL2RenderingContext, name: string) {
			const extension = Reflect.apply(getExtension, this, [name]);
			return name === "KHR_parallel_shader_compile" ? { COMPLETION_STATUS_KHR } : extension;
		});
		WebGL2RenderingContext.prototype.getProgramParameter = function (program, name) {
			if (name === COMPLETION_STATUS_KHR) return !Reflect.get(window, "compiling");
			return getProgramParameter.call(this, program, name);
		};
	});
}

test("the menu opens while the shader compiles, and the water follows by itself", async ({ page }) => {
	await holdCompletion(page);
	await page.goto("/?fixture=liquid-navigation");
	await openNav(page);
	await expect.poll(() => menuOpacity(page), patiently).toBeGreaterThan(0.95);
	await page.waitForTimeout(1000);
	await expect(nav(page)).not.toHaveClass(/rendered/);
	await page.evaluate(() => Reflect.set(window, "compiling", false));
	await expect(nav(page)).toHaveClass(/rendered/, patiently);
});

test("the water still arrives when the browser never reports the shader as finished", async ({ page }) => {
	await holdCompletion(page);
	await page.goto("/?fixture=liquid-navigation");
	await openNav(page);
	await expect(nav(page)).toHaveClass(/rendered/, patiently);
	expect(await page.evaluate(() => Reflect.get(window, "compiling"))).toBe(true);
});

for (const [failure, breakWebGl] of [
	["there is no WebGL 2", () => {
		const { getContext } = HTMLCanvasElement.prototype;
		Reflect.set(HTMLCanvasElement.prototype, "getContext", function (this: HTMLCanvasElement, type: string, options?: object) {
			return type === "webgl2" ? null : Reflect.apply(getContext, this, [type, options]);
		});
	}],
	["the shader is rejected", () => {
		const { shaderSource } = WebGL2RenderingContext.prototype;
		WebGL2RenderingContext.prototype.shaderSource = function (shader, source) {
			shaderSource.call(this, shader, `${source}\nnot a shader`);
		};
	}],
] as const) {
	test(`the menu works without water when ${failure}`, async ({ page }) => {
		const problems: string[] = [];
		page.on("pageerror", (error) => problems.push(error.message));
		await page.addInitScript(breakWebGl);
		await page.goto("/?fixture=liquid-navigation");
		await openNav(page);
		await expect.poll(() => menuOpacity(page), patiently).toBeGreaterThan(0.95);
		await page.waitForTimeout(500);
		await expect(nav(page)).not.toHaveClass(/rendered/);
		await page.getByRole("button", { name: "Open cart, 0 items" }).tap();
		await expect(page.getByRole("dialog")).toBeVisible();
		expect(problems).toEqual([]);
	});
}

test("the water returns after the browser takes its context away", async ({ page }) => {
	await page.goto("/?fixture=liquid-navigation");
	await openNav(page);
	await expect(nav(page)).toHaveClass(/rendered/, patiently);
	const loseContext = await page.locator(".water-surface").evaluateHandle(
		(canvas) => (canvas as HTMLCanvasElement).getContext("webgl2")?.getExtension("WEBGL_lose_context"),
	);
	for (let loss = 0; loss < 2; loss++) {
		await loseContext.evaluate((extension) => extension?.loseContext());
		await expect(nav(page)).not.toHaveClass(/rendered/);
		await expect.poll(() => menuOpacity(page), patiently).toBeGreaterThan(0.95);
		await loseContext.evaluate((extension) => extension?.restoreContext());
		await expect(nav(page)).toHaveClass(/rendered/, patiently);
	}
});

test("each unmounted navigation gives its context back", async ({ page }) => {
	await page.addInitScript(() => {
		const contexts = new Set<WebGL2RenderingContext>();
		const { getContext } = HTMLCanvasElement.prototype;
		Reflect.set(HTMLCanvasElement.prototype, "getContext", function (this: HTMLCanvasElement, type: string, options?: object) {
			const context = Reflect.apply(getContext, this, [type, options]);
			if (context instanceof WebGL2RenderingContext) contexts.add(context);
			return context;
		});
		Reflect.set(window, "waterContexts", () => ({
			created: contexts.size,
			live: [...contexts].filter((context) => !context.isContextLost()).length,
		}));
	});
	const count = () => page.evaluate(() => Reflect.get(window, "waterContexts")());
	await page.goto("/?fixture=liquid-navigation");
	for (let created = 1; created <= 3; created++) {
		await openNav(page);
		await expect.poll(count).toEqual({ created, live: 1 });
		// Leaves the first time with the shader still compiling.
		if (created > 1) await expect(nav(page)).toHaveClass(/rendered/, patiently);
		await page.emulateMedia({ reducedMotion: "reduce" });
		await expect(nav(page)).toHaveCount(0);
		await expect.poll(count).toEqual({ created, live: 0 });
		await page.emulateMedia({ reducedMotion: "no-preference" });
		await expect(sphere(page)).toBeVisible();
	}
});
