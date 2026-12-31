import { getPaperBySlug, getSizeBySlug, getWholesaleCost } from "@jessepomeroy/print-catalog";

const MEDIA_ROOT = "https://media.angelsrest.online/sites/angelsrest.online/web";
const KINDS = [
	"print",
	"print_set",
	"zine",
	"postcard",
	"tapestry",
	"digital_download",
	"merchandise",
] as const;
const CATEGORIES = {
	postcard: "postcards",
	zine: "zines",
	tapestry: "tapestries",
	digital_download: "digital",
	merchandise: "merchandise",
} as const;
const ROLES = new Set(["primary", "cover", "gallery", "set_member", "social_share"]);
const STABLE = /^[A-Za-z0-9]+(?:[._:-][A-Za-z0-9]+)*$/;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const OPTION = /^[a-z0-9]+(?:[._:-][a-z0-9]+)*$/;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const PRESETS = {
	thumb: { filename: "thumb", width: 320 },
	card: { filename: "card", width: 768 },
	display1280: { filename: "display-1280", width: 1280 },
	display2048: { filename: "display-2048", width: 2048 },
	display2560: { filename: "display-2560", width: 2560 },
} as const;

type Kind = (typeof KINDS)[number];
type Preset = keyof typeof PRESETS;

export class ConvexShopProjectionError extends Error {}

function fail(): never {
	throw new ConvexShopProjectionError("Malformed public catalog projection");
}

function object(value: unknown, keys: readonly string[]) {
	if (!value || typeof value !== "object" || Array.isArray(value)) fail();
	if (Object.getPrototypeOf(value) !== Object.prototype) fail();
	const ownKeys = Reflect.ownKeys(value);
	if (ownKeys.length !== keys.length || keys.some((key) => !Object.hasOwn(value, key))) fail();
	return value as Record<string, unknown>;
}

function text(value: unknown, maximum: number, pattern?: RegExp) {
	if (typeof value !== "string") fail();
	if (!value || value !== value.trim() || value.length > maximum) fail();
	if (pattern && !pattern.test(value)) fail();
	return value;
}

function optionalText(value: unknown, maximum: number) {
	return value === null ? undefined : text(value, maximum);
}

function integer(value: unknown, minimum = 0, maximum = 100_000_000) {
	if (!Number.isSafeInteger(value) || (value as number) < minimum || (value as number) > maximum)
		fail();
	return value as number;
}

function pictureUrl(assetId: string) {
	return (preset: Preset) => `${MEDIA_ROOT}/${assetId}/${PRESETS[preset].filename}.webp`;
}

function asset(value: unknown) {
	const item = object(value, ["assetId", "source", "derivatives"]);
	const assetId = text(item.assetId, 36, UUID_V4);
	const source = object(item.source, ["width", "height"]);
	const sourceWidth = integer(source.width, 1, 100_000);
	const sourceHeight = integer(source.height, 1, 100_000);
	const derivatives = object(item.derivatives, Object.keys(PRESETS));
	for (const preset of Object.keys(PRESETS) as Preset[]) {
		const derivative = object(derivatives[preset], ["contentType", "width", "height"]);
		if (derivative.contentType !== "image/webp") fail();
		const derivativeWidth = integer(derivative.width, 1, 100_000);
		const derivativeHeight = integer(derivative.height, 1, 100_000);
		const expectedWidth = Math.min(sourceWidth, PRESETS[preset].width);
		const expectedHeight = Math.max(1, Math.round(sourceHeight * (expectedWidth / sourceWidth)));
		if (derivativeWidth !== expectedWidth || Math.abs(derivativeHeight - expectedHeight) > 1)
			fail();
	}
	return { width: sourceWidth, height: sourceHeight, url: pictureUrl(assetId) };
}

function variants(value: unknown, isPrint: boolean, available: boolean) {
	if (!Array.isArray(value) || value.length > 100 || (available && value.length === 0)) fail();
	const keys = new Set<string>();
	const selectors = new Set<string>();
	let previousOrder = -1;
	const result = value.map((raw) => {
		const item = object(raw, ["key", "order", "materialOption", "sizeOption", "retailPriceCents"]);
		const key = text(item.key, 120, STABLE);
		const order = integer(item.order, 0, 99);
		if (keys.has(key) || order <= previousOrder) fail();
		keys.add(key);
		previousOrder = order;
		let material = null;
		let size = null;
		if (isPrint) {
			const materialValue = object(item.materialOption, ["label", "slug"]);
			const sizeValue = object(item.sizeOption, ["heightInches", "widthInches", "label", "slug"]);
			const materialSlug = text(materialValue.slug, 120, OPTION);
			const sizeSlug = text(sizeValue.slug, 120, OPTION);
			const knownMaterial = getPaperBySlug(materialSlug);
			const knownSize = getSizeBySlug(sizeSlug);
			if (
				!knownMaterial ||
				!knownSize ||
				getWholesaleCost(materialSlug, sizeSlug) === null ||
				materialValue.label !== knownMaterial.name ||
				sizeValue.label !== knownSize.label ||
				sizeValue.widthInches !== knownSize.width ||
				sizeValue.heightInches !== knownSize.height
			)
				fail();
			material = materialSlug;
			size = sizeSlug;
			const selector = `${materialSlug}:${sizeSlug}`;
			if (selectors.has(selector)) fail();
			selectors.add(selector);
		} else if (item.materialOption !== null || item.sizeOption !== null) fail();
		return { order, material, size, retailPriceCents: integer(item.retailPriceCents, 1) };
	});
	if (!isPrint && result.length > 1) fail();
	return result;
}

function media(value: unknown, kind: Kind, available: boolean) {
	if (!Array.isArray(value) || value.length === 0 || value.length > 50) fail();
	const keys = new Set<string>();
	const roleOrders = new Map<string, number>();
	const result = value.map((raw) => {
		const item = object(raw, ["key", "role", "order", "altText", "asset"]);
		const key = text(item.key, 120, STABLE);
		const role = text(item.role, 40);
		const order = integer(item.order, 0, 49);
		if (keys.has(key) || !ROLES.has(role) || order !== (roleOrders.get(role) ?? 0)) fail();
		keys.add(key);
		roleOrders.set(role, order + 1);
		const alt = item.altText === null ? null : text(item.altText, 1_000);
		if (role !== "social_share" && alt === null) fail();
		return { role, alt, ...asset(item.asset) };
	});
	const required = kind === "print" ? "primary" : kind === "print_set" ? "cover" : "gallery";
	if (!result.some((item) => item.role === required)) fail();
	if (kind === "print_set" && available && !result.some((item) => item.role === "set_member"))
		fail();
	return result;
}

function normalize(value: unknown) {
	const baseKeys = [
		"schemaVersion",
		"productId",
		"revisionId",
		"productKind",
		"title",
		"slug",
		"description",
		"seoDescription",
		"currency",
		"saleAvailability",
		"variants",
		"shopPlacement",
		"media",
	];
	if (!value || typeof value !== "object" || Array.isArray(value)) fail();
	const candidate = value as Record<string, unknown>;
	const kind = KINDS.find((entry) => entry === candidate.productKind);
	if (!kind) fail();
	const isPrint = kind === "print" || kind === "print_set";
	const item = object(value, isPrint ? [...baseKeys, "printOptions"] : baseKeys);
	if (item.schemaVersion !== 2 || item.currency !== "usd") fail();
	text(item.productId, 120, STABLE);
	text(item.revisionId, 120, STABLE);
	const availability = item.saleAvailability;
	if (availability !== "available" && availability !== "unavailable") fail();
	const placement = object(item.shopPlacement, ["featured", "orderRank"]);
	if (typeof placement.featured !== "boolean") fail();
	const options = isPrint
		? object(item.printOptions, [
				"borderOptionsEnabled",
				"frameOptionsEnabled",
				"framePriceMultiplierBasisPoints",
			])
		: null;
	if (options && typeof options.borderOptionsEnabled !== "boolean") fail();
	if (options && typeof options.frameOptionsEnabled !== "boolean") fail();
	return {
		kind,
		title: text(item.title, 160),
		slug: text(item.slug, 96, SLUG),
		description: optionalText(item.description, 5_000),
		seoDescription: optionalText(item.seoDescription, 320),
		inStock: availability === "available",
		featured: placement.featured,
		orderRank: placement.orderRank === null ? null : text(placement.orderRank, 120),
		variants: variants(item.variants, isPrint, availability === "available"),
		media: media(item.media, kind, availability === "available"),
		...(options
			? {
					printOptions: {
						bordersEnabled: options.borderOptionsEnabled as boolean,
						framedEnabled: options.frameOptionsEnabled as boolean,
						frameMarkupMultiplier:
							integer(options.framePriceMultiplierBasisPoints, 0, 1_000_000) / 10_000,
					},
				}
			: {}),
	};
}

type Product = ReturnType<typeof normalize>;
type Media = Product["media"][number];

function role(product: Product, name: string) {
	return product.media.filter((item) => item.role === name);
}

function price(product: Product) {
	return product.variants.length
		? Math.min(...product.variants.map((variant) => variant.retailPriceCents)) / 100
		: undefined;
}

function category(kind: Kind) {
	if (kind === "print") return "prints";
	if (kind === "print_set") fail();
	return CATEGORIES[kind];
}

function productImage(item: Media) {
	return {
		thumbnail: item.url("thumb"),
		full: item.url("display1280"),
		original: item.url("display2560"),
		alt: item.alt ?? "",
		width: item.width,
		height: item.height,
	};
}

function setImage(item: Media) {
	const { thumbnail: thumb, ...rest } = productImage(item);
	return { thumb, ...rest };
}

type ShopPrintVariant = {
	paper: string;
	size: string;
	retailPrice: number;
};

type ShopPrintOptions = {
	bordersEnabled: boolean;
	framedEnabled: boolean;
	frameMarkupMultiplier: number;
};

type ConvexProductOutput =
	| {
			productType: "v2";
			product: {
				title: string;
				slug: string;
				description: string | undefined;
				variants: ShopPrintVariant[];
				inStock: boolean;
				featured: boolean;
				images: Array<ReturnType<typeof productImage>>;
				price?: number;
				category?: string;
			} & ShopPrintOptions;
	  }
	| {
			productType: "v1";
			product: {
				title: string;
				slug: string;
				description: string | undefined;
				price: number | undefined;
				category: ReturnType<typeof category>;
				featured: boolean;
				inStock: boolean;
				images: Array<ReturnType<typeof productImage>>;
				seo?: { description: string | undefined; ogImageUrl?: string };
			};
	  };

type ConvexPrintSetOutput = {
	printSet: {
		title: string;
		slug: string;
		description: string | undefined;
		previewImage: string;
		variants: ShopPrintVariant[];
		inStock: boolean;
		parent?: { title: string; slug: string };
	} & ShopPrintOptions;
	images: Array<ReturnType<typeof setImage>>;
};

function catalogProducts(value: unknown) {
	if (!Array.isArray(value)) fail();
	const products = value.map(normalize);
	if (new Set(products.map(({ slug }) => slug)).size !== products.length) fail();
	return products;
}

function compareText(left: string | null | undefined, right: string | null | undefined) {
	const a = left ?? "";
	const b = right ?? "";
	return a < b ? -1 : a > b ? 1 : 0;
}

function compareOrderRank(left: string | null | undefined, right: string | null | undefined) {
	if (left == null && right == null) return 0;
	if (left == null) return 1;
	if (right == null) return -1;
	return compareText(left, right);
}

type Picture = Pick<Media, "width" | "height" | "url">;

type ShopCard = {
	kind: Kind;
	title: string;
	slug: string;
	description: string | undefined;
	featured: boolean;
	orderRank: string | null;
	price: number;
	picture: Picture;
	members: Array<Picture["url"]>;
};

function orderIndexBucket(cards: ShopCard[]) {
	const prints = cards
		.filter((card) => card.kind === "print")
		.sort((left, right) => compareText(left.title, right.title));
	const general = cards
		.filter((card) => card.kind !== "print" && card.kind !== "print_set")
		.sort((left, right) => {
			const byRank = compareOrderRank(left.orderRank, right.orderRank);
			return byRank || compareText(left.title, right.title);
		});
	return [...prints, ...general];
}

function shopIndex(cards: ShopCard[]) {
	if (new Set(cards.map(({ slug }) => slug)).size !== cards.length) fail();
	const products = [
		...orderIndexBucket(cards.filter((card) => card.featured)),
		...orderIndexBucket(cards.filter((card) => !card.featured)),
	];
	return {
		products: products.map(({ picture, ...card }) => ({
			title: card.title,
			slug: card.slug,
			preview: picture.url("card"),
			previewSrcset:
				picture.width <= 320
					? `${picture.url("thumb")} ${picture.width}w`
					: `${picture.url("thumb")} 320w, ${picture.url("card")} ${Math.min(picture.width, 768)}w`,
			previewWidth: picture.width,
			previewHeight: picture.height,
			price: card.price,
			...(card.kind === "print" ? { startingPrice: card.price } : {}),
			category: category(card.kind),
			featured: card.featured,
			inStock: true,
		})),
		printSets: cards
			.filter((card) => card.kind === "print_set")
			.map((card) => ({
				title: card.title,
				slug: card.slug,
				description: card.description,
				previewImage: card.picture.url("card"),
				preview1: card.members[0]?.("thumb"),
				preview2: card.members[1]?.("thumb"),
				startingPrice: card.price,
				price: card.price,
			})),
	};
}

/** The shop index from the short card list. */
export function adaptConvexShopCards(value: unknown) {
	if (!Array.isArray(value)) fail();
	return shopIndex(
		value.map((raw): ShopCard => {
			const card = object(raw, [
				"productKind",
				"title",
				"slug",
				"featured",
				"orderRank",
				"startingPriceCents",
				"image",
				"printSet",
			]);
			const kind = KINDS.find((entry) => entry === card.productKind);
			if (!kind || typeof card.featured !== "boolean") fail();
			const image = object(card.image, ["assetId", "width", "height"]);
			const set =
				kind === "print_set" ? object(card.printSet, ["description", "memberAssetIds"]) : null;
			if (!set && card.printSet !== null) fail();
			const members = set ? set.memberAssetIds : [];
			if (!Array.isArray(members) || (set && members.length === 0)) fail();
			return {
				kind,
				title: text(card.title, 160),
				slug: text(card.slug, 96, SLUG),
				description: set ? optionalText(set.description, 5_000) : undefined,
				featured: card.featured,
				orderRank: card.orderRank === null ? null : text(card.orderRank, 120),
				price: integer(card.startingPriceCents, 1) / 100,
				picture: {
					width: integer(image.width, 1, 100_000),
					height: integer(image.height, 1, 100_000),
					url: pictureUrl(text(image.assetId, 36, UUID_V4)),
				},
				members: members.map((assetId) => pictureUrl(text(assetId, 36, UUID_V4))),
			};
		}),
	);
}

/**
 * The shop index from the full public catalog. Used only while the live backend
 * is older than `listShopCards`.
 */
export function adaptConvexIndex(value: unknown) {
	return shopIndex(
		catalogProducts(value)
			.filter((product) => product.inStock)
			.map((product): ShopCard => {
				const isSet = product.kind === "print_set";
				const picture = role(
					product,
					product.kind === "print" ? "primary" : isSet ? "cover" : "gallery",
				)[0];
				const amount = price(product);
				if (!picture || amount === undefined) fail();
				return {
					kind: product.kind,
					title: product.title,
					slug: product.slug,
					description: product.description,
					featured: product.featured,
					orderRank: product.orderRank,
					price: amount,
					picture,
					members: role(product, "set_member").map(({ url }) => url),
				};
			}),
	);
}

function selectProduct(value: unknown, productSlug?: string) {
	if (productSlug !== undefined) {
		return catalogProducts(value).find((product) => product.slug === productSlug) ?? null;
	}
	return value === null ? null : normalize(value);
}

export function assertConvexPublishedDetailSlug(value: unknown, requestedSlug: string) {
	if (value !== null && normalize(value).slug !== requestedSlug) fail();
}

export function adaptConvexProduct(
	value: unknown,
	productSlug?: string,
): ConvexProductOutput | null {
	const product = selectProduct(value, productSlug);
	if (!product) return null;
	if (product.kind === "print_set") return null;
	if (product.kind === "print") {
		const primary = role(product, "primary")[0];
		if (!primary || !product.printOptions) fail();
		return {
			productType: "v2" as const,
			product: {
				title: product.title,
				slug: product.slug,
				description: product.description,
				variants: product.variants.map((variant) => ({
					paper: variant.material as string,
					size: variant.size as string,
					retailPrice: variant.retailPriceCents / 100,
				})),
				...product.printOptions,
				inStock: product.inStock,
				featured: product.featured,
				images: [productImage(primary)],
			},
		};
	}
	const gallery = role(product, "gallery");
	const social = role(product, "social_share")[0];
	return {
		productType: "v1" as const,
		product: {
			title: product.title,
			slug: product.slug,
			description: product.description,
			price: price(product),
			category: category(product.kind),
			featured: product.featured,
			inStock: product.inStock,
			images: gallery.map(productImage),
			...(product.seoDescription || social
				? {
						seo: {
							description: product.seoDescription,
							...(social ? { ogImageUrl: social.url("display1280") } : {}),
						},
					}
				: {}),
		},
	};
}

export function adaptConvexPrintSet(
	value: unknown,
	productSlug?: string,
): ConvexPrintSetOutput | null {
	const product = selectProduct(value, productSlug);
	if (!product) return null;
	if (product.kind !== "print_set") return null;
	const cover = role(product, "cover")[0];
	if (!cover || !product.printOptions) fail();
	return {
		printSet: {
			title: product.title,
			slug: product.slug,
			description: product.description,
			previewImage: cover.url("card"),
			variants: product.variants.map((variant) => ({
				paper: variant.material as string,
				size: variant.size as string,
				retailPrice: variant.retailPriceCents / 100,
			})),
			...product.printOptions,
			inStock: product.inStock,
		},
		images: role(product, "set_member").map(setImage),
	};
}
