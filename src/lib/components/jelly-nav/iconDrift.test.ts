import { describe, expect, it } from "vitest";
import { advanceDrift, type IconDrift, iconOutlines, REPORT_STEPS } from "./iconDrift";
import { createInnerIcons, stepInnerIcons } from "./innerIcons";

const STEP = 1000 / 30;
const drift = (start = 5000): IconDrift => ({ icons: createInnerIcons(6), start, step: 0 });

const shape = (localName: string, attributes: Record<string, string>) => ({
	localName,
	getAttribute: (name: string) => attributes[name] ?? null,
});
const icon = (...children: ReturnType<typeof shape>[]) => ({ children }) as unknown as Element;

describe("resting icon drift", () => {
	it("follows the same physics as the page's own animation frames", () => {
		const icons = createInnerIcons(6);
		for (let step = 1; step <= 90; step++) stepInnerIcons(icons, STEP / 1000, 5 + step / 30);
		const resting = drift();
		advanceDrift(resting, 5000 + 90.5 * STEP);
		expect(resting.step).toBe(90);
		resting.icons.forEach((shown, i) => {
			expect(shown.x).toBeCloseTo(icons[i].x, 6);
			expect(shown.y).toBeCloseTo(icons[i].y, 6);
		});
	});

	it("reaches the same position however often it is asked, so a touch causes no jump", () => {
		const worker = drift();
		for (let now = 5000; now < 15_000; now += 41) advanceDrift(worker, now);
		advanceDrift(worker, 15_000);
		const page = drift();
		advanceDrift(page, 15_000);
		expect(page).toEqual(worker);
		advanceDrift(page, 14_000);
		expect(page).toEqual(worker);
	});

	it("does not replay hours of drift after the device wakes", () => {
		const resting = drift();
		advanceDrift(resting, 5000 + 8 * 60 * 60 * 1000);
		const steps = resting.step;
		const skipped: IconDrift = { ...drift(), step: steps - 2 * REPORT_STEPS };
		advanceDrift(skipped, 5000 + 8 * 60 * 60 * 1000);
		expect(resting).toEqual(skipped);
	});
});

describe("icon outlines", () => {
	it("copies paths, circles and rounded rectangles", () => {
		const outlines = iconOutlines([
			icon(shape("path", { d: "m21 15-3 3" }), shape("circle", { cx: "9", cy: "8", r: "2" })),
			icon(shape("rect", { x: "3", y: "3", width: "18", height: "16", rx: "2" })),
		]);
		expect(outlines).toEqual([
			["m21 15-3 3", "M9 6h0a2 2 0 0 1 2 2v0a2 2 0 0 1 -2 2h0a2 2 0 0 1 -2 -2v0a2 2 0 0 1 2 -2z"],
			["M5 3h14a2 2 0 0 1 2 2v12a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-12a2 2 0 0 1 2 -2z"],
		]);
	});

	it("leaves an icon it cannot copy to the page", () => {
		expect(iconOutlines([icon(shape("path", { d: "M0 0" }), shape("ellipse", {}))])).toBeNull();
	});
});
