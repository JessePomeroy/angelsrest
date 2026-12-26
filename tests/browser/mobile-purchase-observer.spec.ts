import { expect, test } from "@playwright/test";

test("queued visibility changes keep keyboard navigation above purchase controls", { tag: "@phone-chrome" }, async ({ page, isMobile }) => {
	test.skip(!isMobile, "Mobile purchase controls");
	test.setTimeout(60_000); // Software rendering can take seconds to draw the first frames.
	await page.setViewportSize({ width: 402, height: 874 });
	await page.emulateMedia({ reducedMotion: "no-preference" });
	await page.addInitScript(() => {
		const NativeObserver = window.IntersectionObserver;
		let deliverQueuedChanges: (() => void) | undefined;
		window.IntersectionObserver = class extends NativeObserver {
			constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
				super((entries, observer) => {
					const current = entries.find((entry) => entry.target.classList.contains("sticky-bar") && entry.isIntersecting);
					if (current) {
						deliverQueuedChanges = () => {
							// Coalesce the bar's earlier offscreen state and current visible
							// state in one delivery, as the asynchronous observer API permits.
							const earlier: IntersectionObserverEntry = {
								time: current.time - 1,
								target: current.target,
								rootBounds: current.rootBounds,
								boundingClientRect: new DOMRectReadOnly(current.boundingClientRect.x, innerHeight + 1, current.boundingClientRect.width, current.boundingClientRect.height),
								intersectionRect: new DOMRectReadOnly(),
								intersectionRatio: 0,
								isIntersecting: false,
							};
							callback([earlier, current], observer);
							document.documentElement.dataset.purchaseVisibilityDelivered = "true";
						};
						document.documentElement.dataset.purchaseVisibilityReady = "true";
					}
					callback(entries, observer);
				}, options);
			}
		};
		window.addEventListener("test:purchase-visibility", () => {
			if (!deliverQueuedChanges) throw new Error("Purchase observer is not ready");
			deliverQueuedChanges();
		});
	});
	await page.goto("/?fixture=chrome&purchase=true&kind=product");
	const sphere = page.locator(".sphere");
	await expect(sphere).toBeInViewport();
	await expect(page.locator(".sticky-bar")).toHaveCSS("bottom", "0px");
	await expect(page.locator("html")).toHaveAttribute("data-purchase-visibility-ready", "true");
	// The photo pushes the purchase controls off screen just before they dock. A sphere that
	// mounts in between slides up from the bottom; let that finish before judging keyboard moves.
	await expect.poll(() => page.evaluate(() => {
		const bar = document.querySelector(".sticky-bar.stuck")?.getBoundingClientRect();
		const sphere = document.querySelector(".sphere")?.getBoundingClientRect();
		return bar && sphere ? bar.y - sphere.bottom : -Infinity;
	}), { timeout: 30_000 }).toBeGreaterThanOrEqual(0);
	await page.evaluate(() => window.dispatchEvent(new Event("test:purchase-visibility")));
	await expect(page.locator("html")).toHaveAttribute("data-purchase-visibility-delivered", "true");
	await sphere.focus();
	for (let step = 0; step < 8; step++) await page.keyboard.press("ArrowDown");
	// An immediate positive gap can precede an overlapping animation target.
	// Observe the movement, including its settled position, rather than a single frame.
	// The sphere moves at most 50 ms per drawn frame, so a slow renderer needs frames, not just time.
	const minimumGap = await page.evaluate(() => new Promise<number>((resolve) => {
		const start = performance.now();
		let minimum = Infinity;
		let frames = 0;
		function sample() {
			const bar = document.querySelector(".sticky-bar")?.getBoundingClientRect();
			const sphere = document.querySelector(".sphere")?.getBoundingClientRect();
			minimum = Math.min(minimum, bar && sphere ? bar.y - sphere.bottom : -Infinity);
			frames++;
			if (performance.now() - start < 1200 || frames < 12) requestAnimationFrame(sample);
			else resolve(minimum);
		}
		requestAnimationFrame(sample);
	}));
	expect(minimumGap).toBeGreaterThanOrEqual(0);
});
