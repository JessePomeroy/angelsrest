import { describe, expect, it } from "vitest";
import { sameProportions } from "./sameProportions";

describe("sameProportions", () => {
	it.each([
		["exact", { width: 320, height: 427 }, { width: 3000, height: 4000 }],
		["landscape, rounded down", { width: 90, height: 59 }, { width: 1600, height: 1067 }],
		["portrait, rounded down", { width: 90, height: 134 }, { width: 1067, height: 1600 }],
	])("accepts a smaller copy: %s", (_name, file, photo) => {
		expect(sameProportions(file, photo)).toBe(true);
	});

	it.each([
		["a square crop", { width: 90, height: 90 }, { width: 1600, height: 1067 }],
		["a 4:3 crop of a 3:2 photo", { width: 90, height: 67 }, { width: 1600, height: 1067 }],
	])("refuses %s", (_name, file, photo) => {
		expect(sameProportions(file, photo)).toBe(false);
	});
});
