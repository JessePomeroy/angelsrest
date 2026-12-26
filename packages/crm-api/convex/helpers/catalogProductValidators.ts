import type { Infer } from "convex/values";
import { v } from "convex/values";

export const catalogProductKindValidator = v.union(
	v.literal("print"),
	v.literal("print_set"),
	v.literal("zine"), v.literal("postcard"),
	v.literal("tapestry"),
	v.literal("digital_download"),
	v.literal("merchandise"),
);

export type CatalogProductKind = Infer<typeof catalogProductKindValidator>;

export const catalogFulfillmentModeValidator = v.union(
	v.literal("production_partner"),
	v.literal("merchant_fulfilled"),
	v.literal("digital_delivery"),
);

export const catalogSaleAvailabilityValidator = v.union(
	v.literal("available"),
	v.literal("unavailable"),
);

export const catalogVariantStatusValidator = v.union(
	v.literal("enabled"),
	v.literal("disabled"),
);

export const catalogRevisionSourceValidator = v.union(
	v.literal("admin"),
	v.literal("sanityImport"),
	v.literal("restore"),
);

export const CATALOG_PRODUCT_LIMITS = {
	productsPerKind: 500,
	variantsPerRevision: 100,
	productKey: 120,
	title: 160,
	slug: 96,
	description: 5_000,
	variantKey: 120,
	optionKey: 120,
	retailPriceCents: 100_000_000,
	framePriceMultiplierBasisPoints: 1_000_000,
} as const;

const IDENTITY_KEY_PATTERN = /^[A-Za-z0-9]+(?:[._:-][A-Za-z0-9]+)*$/;
const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function validateCatalogProductKey(productKey: string) {
	if (
		!productKey
		|| productKey.length > CATALOG_PRODUCT_LIMITS.productKey
		|| !IDENTITY_KEY_PATTERN.test(productKey)
	) {
		throw new Error("Product key must contain only stable letters, numbers, dots, colons, underscores, or hyphens");
	}
}

export function canonicalCatalogSlug(slug: string | undefined) {
	return slug || undefined;
}

export function validateCatalogProductSlug(slug: string | undefined) {
	if (slug !== undefined && slug.length > CATALOG_PRODUCT_LIMITS.slug) {
		throw new Error(`Product slug must be ${CATALOG_PRODUCT_LIMITS.slug} characters or fewer`);
	}
	if (slug !== undefined && !SLUG_PATTERN.test(slug)) {
		throw new Error("Product slug must contain only lowercase letters, numbers, and single hyphens");
	}
}

export function validateCatalogTimestamp(value: number, field: string) {
	if (!Number.isSafeInteger(value) || value < 0) {
		throw new Error(`${field} must be a non-negative safe integer`);
	}
}
