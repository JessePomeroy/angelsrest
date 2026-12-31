import { expect, test, type Page } from "@playwright/test";

const nav = (page: Page) => page.locator(".jelly-nav");

const iconPositions = (page: Page) => page.locator(".floating-icon").evaluateAll(
	icons => icons.map(icon => getComputedStyle(icon).transform),
);

/** What a canvas shows now, including one that a worker draws. */
const pixels = (page: Page, canvas: string) => page.locator(canvas).evaluate((element) => {
	const copy = document.createElement("canvas");
	copy.width = copy.height = 80;
	const context = copy.getContext("2d");
	context?.drawImage(element as HTMLCanvasElement, 0, 0, 80, 80);
	return [...(context?.getImageData(0, 0, 80, 80).data ?? [])].join();
});

/** Counts work that wakes the page: animation frames and sub-second timers. */
async function countPageWork(page: Page) {
	await page.addInitScript(() => {
		const work = { frames: 0, timers: 0 };
		Object.defineProperty(window, "pageWork", { get: () => ({ ...work }) });
		const { requestAnimationFrame, setTimeout } = window;
		window.requestAnimationFrame = callback => requestAnimationFrame.call(window, time => { work.frames++; callback(time); });
		window.setTimeout = ((callback: () => void, delay = 0, ...args: []) =>
			setTimeout.call(window, () => { if (delay < 1000) work.timers++; callback(...args); }, delay)) as typeof window.setTimeout;
	});
	return () => page.evaluate(() => Reflect.get(window, "pageWork") as { frames: number; timers: number });
}

test("floating navigation icons keep drifting at rest and suspend when hidden", async ({ page }) => {
	test.setTimeout(60_000);
	await page.setViewportSize({ width: 390, height: 844 });
	await page.emulateMedia({ reducedMotion: "no-preference" });
	await page.goto("/?fixture=liquid-navigation");
	await expect(page.locator(".sphere")).toBeVisible();
	const moving = await iconPositions(page);
	await expect.poll(() => iconPositions(page)).not.toEqual(moving);

	await expect(nav(page)).toHaveClass(/resting/, { timeout: 30_000 });
	await expect(page.locator(".resting-icons")).toHaveCSS("opacity", "0.9");
	await expect(page.locator(".inner-links")).toHaveCSS("opacity", "0");
	const handedOver = await iconPositions(page);
	// Safari's engine can hand back an empty first copy of a canvas a worker draws.
	await pixels(page, ".resting-icons");
	const drawn = await pixels(page, ".resting-icons");
	await expect.poll(() => pixels(page, ".resting-icons")).not.toBe(drawn);

	const setHidden = (hidden: boolean) => page.evaluate((value) => {
		Object.defineProperty(document, "hidden", { configurable: true, value });
		document.dispatchEvent(new Event("visibilitychange"));
	}, hidden);
	await setHidden(true);
	// The page picks the icons up where the worker showed them, then nothing moves.
	const hidden = await iconPositions(page);
	expect(hidden).not.toEqual(handedOver);
	await page.waitForTimeout(100);
	const frozen = await pixels(page, ".resting-icons");
	await page.waitForTimeout(500);
	expect(await iconPositions(page)).toEqual(hidden);
	expect(await pixels(page, ".resting-icons")).toBe(frozen);
	await setHidden(false);
	await expect.poll(() => iconPositions(page)).not.toEqual(hidden);
	await expect(nav(page)).toHaveClass(/resting/, { timeout: 30_000 });
});

test("an idle mobile page schedules no animation frames", async ({ page, isMobile, browserName }) => {
	test.skip(!isMobile);
	test.setTimeout(60_000);
	await page.emulateMedia({ reducedMotion: "no-preference" });
	const pageWork = await countPageWork(page);
	await page.goto("/?fixture=chrome");
	await expect(nav(page)).toHaveClass(/resting/, { timeout: 30_000 });
	const before = await pageWork();
	await page.waitForTimeout(2000);
	const after = await pageWork();
	// The nav, grain and gradient all animate here; previously about 60 frames a second.
	expect(after.frames - before.frames).toBeLessThanOrEqual(2);
	// Without worker WebGL the grain keeps its 125ms timer on the page.
	if (browserName === "chromium") expect(after.timers - before.timers).toBeLessThanOrEqual(2);
});

test("a pending lazy image adds no more page frames than the gradient's steps", async ({ page, isMobile, browserName }) => {
	test.skip(!isMobile || browserName !== "chromium", "Reads Chromium's own rendering counters.");
	test.setTimeout(60_000);
	await page.emulateMedia({ reducedMotion: "no-preference" });
	await page.goto("/?fixture=chrome");
	// While an image waits below the fold, Chromium runs a page frame for every
	// change of an animated transform, even one that the compositor animates.
	await page.evaluate(() => {
		const image = Object.assign(new Image(1, 1), { loading: "lazy", src: "/never-requested.png" });
		image.style.cssText = "position: absolute; top: 30000px";
		document.body.append(image);
	});
	await expect(nav(page)).toHaveClass(/resting/, { timeout: 30_000 });
	const session = await page.context().newCDPSession(page);
	await session.send("Performance.enable");
	const read = async () => {
		const { metrics } = await session.send("Performance.getMetrics");
		const value = (name: string) => metrics.find(metric => metric.name === name)?.value ?? Number.NaN;
		return { styles: value("RecalcStyleCount"), seconds: value("Timestamp") };
	};
	const before = await read();
	await page.waitForTimeout(2000);
	const after = await read();
	// The gradient drifts in 15 steps a second; previously about 60 frames a second.
	expect((after.styles - before.styles) / (after.seconds - before.seconds)).toBeLessThanOrEqual(18);
});

test("resting water redraws only its ripples, within a 30fps budget", async ({ page, isMobile }) => {
	test.skip(!isMobile);
	test.setTimeout(60_000);
	await page.emulateMedia({ reducedMotion: "no-preference" });
	const pageWork = await countPageWork(page);
	await page.goto("/?fixture=liquid-navigation");
	const sphere = page.locator(".sphere");
	// Open, then closed again: neither resting state may touch the document.
	for (const expanded of ["true", "false"]) {
		await sphere.tap();
		await expect(sphere).toHaveAttribute("aria-expanded", expanded);
		await expect(nav(page)).toHaveClass(/rendered/, { timeout: 30_000 });
		if (expanded === "false") await expect(nav(page)).toHaveClass(/resting/, { timeout: 30_000 });
		await expect(async () => {
			const before = await pageWork();
			const { changes, seconds } = await nav(page).evaluate(async (element) => {
				let changes = 0;
				const observer = new MutationObserver((records) => { changes += records.length; });
				observer.observe(element, { attributes: true, childList: true, subtree: true, characterData: true });
				const started = performance.now();
				await new Promise(resolve => setTimeout(resolve, 1000));
				observer.disconnect();
				return { changes, seconds: (performance.now() - started) / 1000 };
			});
			const frames = (await pageWork()).frames - before.frames;
			// The photograph's reflection may fade in or out meanwhile.
			expect(changes).toBeLessThanOrEqual(2);
			expect(frames).toBeGreaterThan(0);
			expect(frames).toBeLessThanOrEqual(Math.ceil(seconds * 30) + 2);
		}).toPass({ timeout: 20_000, intervals: [250] });
	}

	// Leaving the liquid navigation takes its worker with it.
	expect(page.workers().map(worker => worker.url()).filter(url => url.includes("iconDrift.worker"))).toHaveLength(1);
	await page.emulateMedia({ reducedMotion: "reduce" });
	await expect(nav(page)).toHaveCount(0);
	await expect.poll(() => page.workers().length).toBe(0);
});

for (const [failure, script] of [
	["cannot load", null],
	["has no canvas", "OffscreenCanvas.prototype.getContext = () => null;"],
	["fails while it draws", "OffscreenCanvasRenderingContext2D.prototype.clearRect = () => { throw new Error('synthetic failure'); };"],
] as const) {
	test(`the page keeps drawing the icons when their worker ${failure}`, async ({ page }) => {
		test.setTimeout(60_000);
		await page.setViewportSize({ width: 390, height: 844 });
		await page.emulateMedia({ reducedMotion: "no-preference" });
		const problems: string[] = [];
		page.on("pageerror", error => problems.push(error.message));
		let requested = 0;
		await page.route("**/iconDrift.worker*", async (route) => {
			requested++;
			if (script === null) return route.fulfill({ status: 404 });
			const response = await route.fetch();
			await route.fulfill({ response, body: `${script}\n${await response.text()}` });
		});
		await page.goto("/?fixture=liquid-navigation");
		await expect.poll(() => requested, { timeout: 30_000 }).toBeGreaterThan(0);
		await page.waitForTimeout(1000);
		const drawn = await iconPositions(page);
		await expect.poll(() => iconPositions(page)).not.toEqual(drawn);
		await expect(nav(page)).not.toHaveClass(/resting/);
		await expect(page.locator(".inner-links")).toHaveCSS("opacity", "0.9");
		expect(problems).toEqual([]);
	});
}

test("the icons survive a trip through the back/forward cache events", async ({ page }) => {
	test.setTimeout(60_000);
	await page.setViewportSize({ width: 390, height: 844 });
	await page.emulateMedia({ reducedMotion: "no-preference" });
	await page.goto("/?fixture=liquid-navigation");
	await expect(nav(page)).toHaveClass(/resting/, { timeout: 30_000 });
	// Safari's engine can hand back an empty first copy of a canvas a worker draws.
	await pixels(page, ".resting-icons");
	const workers = page.workers().length;
	// The order browsers use. A Playwright page is never really cached or hidden.
	const cached = (away: boolean) => page.evaluate((value) => {
		if (value) window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
		Object.defineProperty(document, "hidden", { configurable: true, value });
		document.dispatchEvent(new Event("visibilitychange"));
		if (!value) window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
	}, away);
	for (let trip = 0; trip < 2; trip++) {
		await cached(true);
		await page.waitForTimeout(100);
		const frozen = await pixels(page, ".resting-icons");
		await page.waitForTimeout(300);
		expect(await pixels(page, ".resting-icons")).toBe(frozen);
		await cached(false);
		await expect(nav(page)).not.toHaveClass(/resting/);
		await expect(nav(page)).toHaveClass(/resting/, { timeout: 30_000 });
	}
	const drawn = await pixels(page, ".resting-icons");
	await expect.poll(() => pixels(page, ".resting-icons")).not.toBe(drawn);
	expect(page.workers()).toHaveLength(workers);
});

test("a move whose first frame comes late still arrives", { tag: "@phone-chrome" }, async ({ page }) => {
	test.setTimeout(60_000);
	await page.setViewportSize({ width: 390, height: 844 });
	await page.emulateMedia({ reducedMotion: "no-preference" });
	await page.goto("/?fixture=liquid-navigation");
	await expect(nav(page)).toHaveClass(/resting/, { timeout: 30_000 });
	const sphere = page.locator(".sphere");
	const top = () => sphere.evaluate(element => element.getBoundingClientRect().top);
	const start = await top();
	// A busy phone: nothing is drawn for two seconds after the key press.
	await sphere.evaluate((element) => {
		element.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true }));
		const pressed = performance.now();
		while (performance.now() - pressed < 2000);
	});
	await expect.poll(async () => Math.round(start - await top())).toBe(24);
	await expect(nav(page)).toHaveClass(/resting/, { timeout: 30_000 });
	expect(Math.round(start - await top())).toBe(24);
});
