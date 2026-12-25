import { describe, expect, test } from "vitest";
import {
	CATALOG_PRODUCT_LIMITS,
	validateCatalogProductKey,
	validateCatalogProductSlug,
} from "./catalogProductValidators";

describe("catalog product identity validation boundaries", () => {
	test("accepts the product-key ceiling and rejects empty, malformed, or oversized keys", () => {
		expect(() => validateCatalogProductKey("a".repeat(CATALOG_PRODUCT_LIMITS.productKey)))
			.not.toThrow();
		for (const value of [
			"",
			"contains space",
			"contains/slash",
			"a".repeat(CATALOG_PRODUCT_LIMITS.productKey + 1),
		]) {
			expect(() => validateCatalogProductKey(value)).toThrow(/product key/i);
		}
	});

	test("accepts the slug ceiling and rejects empty, malformed, or oversized slugs", () => {
		expect(() => validateCatalogProductSlug("a".repeat(CATALOG_PRODUCT_LIMITS.slug)))
			.not.toThrow();
		for (const slug of [
			"",
			"Uppercase",
			"double--hyphen",
			"a".repeat(CATALOG_PRODUCT_LIMITS.slug + 1),
		]) {
			expect(() => validateCatalogProductSlug(slug)).toThrow(/product slug/i);
		}
	});
});
