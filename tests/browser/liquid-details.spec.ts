import { expect, test, type Page } from "@playwright/test";
async function observeCartDroplet(page: Page) {
	await page.evaluate(() => {
		delete document.documentElement.dataset.cartDroplet;
		// Record the transient node before Playwright's click finishes its
		// rendering wait on software WebGL. No animation timing is changed.
		const observer = new MutationObserver((records) => {
			const appeared = records.some((record) => [...record.addedNodes].some((node) =>
				node instanceof HTMLElement && node.matches(".cart-droplet"),
			));
			if (!appeared) return;
			document.documentElement.dataset.cartDroplet = raised ? "above-cart" : "beneath-cart";
			observer.disconnect();
		});
		observer.observe(document.body, { childList: true, subtree: true });
		// The top layer paints in the order of these calls, so the droplet's must
		// come while the cart's dialog is already open.
		let raised = false;
		const { showPopover } = HTMLElement.prototype;
		HTMLElement.prototype.showPopover = function (...options) {
			raised = this.matches(".cart-droplet") && document.querySelector("dialog[open]") !== null;
			showPopover.apply(this, options);
		};
	});
}

test("the cart opens at once with the droplet above it, and motion changes preserve access", { tag: "@phone-chrome" }, async ({ page, isMobile }) => {
	test.skip(!isMobile);
	test.setTimeout(60_000);
	await page.emulateMedia({ reducedMotion: "no-preference" });
	await page.goto("/?fixture=liquid-details");
	await expect(page.locator(".sphere")).toBeVisible();
	await observeCartDroplet(page);
	await page.getByRole("button", { name: "Add print" }).tap();
	await expect(page.locator("html")).toHaveAttribute("data-cart-droplet", "above-cart");
	await expect(page.getByRole("dialog")).toBeVisible();
	await expect(page.getByRole("button", { name: "Close cart" })).toBeFocused();
	await expect(page.locator(".cart-droplet")).toHaveCount(0);
	await page.keyboard.press("Escape");
	await expect(page.getByRole("dialog")).toHaveCount(0);
	await expect(page.getByRole("button", { name: "Add print" })).toBeFocused();
	await page.getByRole("button", { name: "Add print" }).tap();
	await page.emulateMedia({ reducedMotion: "reduce" });
	await expect(page.locator(".jelly-nav")).toHaveCount(0);
	await expect(page.getByRole("dialog")).toBeVisible();
});

test("a droplet in flight never moves the cart, whatever interrupts it", async ({ page, isMobile }) => {
	test.skip(!isMobile);
	test.setTimeout(60_000);
	await page.emulateMedia({ reducedMotion: "no-preference" });
	await page.clock.install();
	await page.goto("/?fixture=liquid-details");
	await expect(page.locator(".sphere")).toBeVisible();
	// From here the droplet only moves when the test says so.
	await page.clock.pauseAt(await page.evaluate(() => Date.now() + 5000));
	const add = page.getByRole("button", { name: "Add print" });
	const cart = page.getByRole("dialog");
	const droplet = page.locator(".cart-droplet");
	const launch = async () => {
		await observeCartDroplet(page);
		await add.dispatchEvent("click");
		await expect(cart).toBeVisible();
		await page.clock.runFor(300);
		await expect(droplet).toHaveCount(1);
		await expect(page.locator("html")).toHaveAttribute("data-cart-droplet", "above-cart");
	};
	const land = async () => {
		await page.clock.runFor(700);
		await expect(droplet).toHaveCount(0);
	};

	await launch();
	expect(await droplet.evaluate((element) => element.matches(":popover-open"))).toBe(true);
	await page.keyboard.press("Escape");
	await expect(cart).toHaveCount(0);
	// Adding again mid-flight needs a new droplet: the old one is beneath the new dialog.
	await expect(droplet).toHaveCount(1);
	await launch();
	await expect(cart).toHaveCount(1);

	// The buyer closes the cart: the droplet lands and nothing opens it again.
	await page.keyboard.press("Escape");
	await expect(cart).toHaveCount(0);
	await land();
	await page.clock.runFor(3000);
	await expect(cart).toHaveCount(0);

	// The buyer leaves the tab: no droplet waits for them, but the cart does.
	await launch();
	await page.evaluate(() => {
		Object.defineProperty(document, "hidden", { configurable: true, value: true });
		document.dispatchEvent(new Event("visibilitychange"));
	});
	await expect(droplet).toHaveCount(0);
	await expect(cart).toBeVisible();
});

test("the second half of a double tap cannot press the cart that just opened", async ({ page, isMobile }) => {
	test.skip(!isMobile);
	test.setTimeout(60_000);
	await page.emulateMedia({ reducedMotion: "no-preference" });
	await page.goto("/?fixture=liquid-details");
	await expect(page.locator(".sphere")).toBeVisible();
	const cart = page.getByRole("dialog");
	// Both taps in one task: a busy test machine cannot stretch the gap between them.
	const doubleTap = (awayFromButton: number) => page.getByRole("button", { name: "Add print" }).evaluate(async (button, away) => {
		const box = button.getBoundingClientRect();
		const point = { clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 + away };
		const tap = (target: Element | null) => target?.dispatchEvent(new MouseEvent("click", { ...point, bubbles: true, cancelable: true }));
		tap(button);
		await Promise.resolve();
		const second = document.elementFromPoint(point.clientX, point.clientY);
		tap(second);
		return second?.className;
	}, awayFromButton);

	expect(await doubleTap(0)).toContain("cart-dialog");
	await expect(page.locator(".cart-droplet")).toHaveCount(0);
	await expect(cart).toBeVisible();
	await expect(cart.locator(".quantity")).toHaveText("1");
	// The same spot works again once a double tap is over. Wait out the full guard:
	// the droplet count above can also pass before the droplet has appeared.
	await page.waitForTimeout(500);
	await page.mouse.click(20, 10);
	await expect(cart).toHaveCount(0);
	// Everywhere else works from the start.
	expect(await doubleTap(200)).toContain("cart-dialog");
	await expect(cart).toHaveCount(0);
	await expect(page.locator(".cart-droplet")).toHaveCount(0);
});

test("reduced motion adds without a droplet or delay", async ({ page }) => {
	await page.emulateMedia({ reducedMotion: "reduce" });
	await page.goto("/?fixture=liquid-details");
	await page.getByRole("button", { name: "Add print" }).click();
	await expect(page.getByRole("dialog")).toBeVisible();
	await expect(page.locator(".cart-droplet")).toHaveCount(0);
});

test("resting over a marked photo briefly reveals the lens, and opening clears it", { tag: "@phone-chrome" }, async ({ page, isMobile }) => {
	test.skip(!isMobile);
	test.setTimeout(60_000);
	await page.emulateMedia({ reducedMotion: "no-preference" });
	await page.goto("/?fixture=liquid-details");
	await expect(page.locator(".photo-lens")).toHaveClass(/visible/, { timeout: 15000 });
	const colored = await page.locator(".photo-lens").evaluate((element) => {
		const canvas = element as HTMLCanvasElement;
		return canvas.getContext("2d")?.getImageData(80, 80, 1, 1).data[3];
	});
	expect(colored).toBe(255);
	await page.locator(".sphere").tap();
	await expect(page.locator(".photo-lens")).not.toHaveClass(/visible/);
});

test("the real print-set add button opens its cart with the droplet above it", { tag: "@phone-chrome" }, async ({ page, isMobile }) => {
	test.skip(!isMobile);
	test.setTimeout(60_000);
	await page.emulateMedia({ reducedMotion: "no-preference" });
	await page.goto("/?fixture=liquid-shop");
	await expect(page.locator(".sphere")).toBeVisible();
	await observeCartDroplet(page);
	await page.getByRole("button", { name: /add to cart/i }).first().click();
	await expect(page.locator("html")).toHaveAttribute("data-cart-droplet", "above-cart");
	await expect(page.getByRole("dialog")).toBeVisible();
	await expect(page.locator(".cart-count")).toHaveText("1");
});
