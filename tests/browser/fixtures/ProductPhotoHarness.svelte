<script lang="ts">
// The shop list, and the pages it leads to, with photos from a local test server.
import Product from "../../../src/routes/shop/[slug]/+page.svelte";
import PrintSet from "../../../src/routes/shop/sets/[slug]/+page.svelte";
import Shop from "../../../src/routes/shop/+page.svelte";
import { deliveryData, printSetData } from "./data";
import { draftPreviewData } from "./draftPreview";

const params = new URLSearchParams(window.location.search);
const photo = (name: string, file: string) => `${params.get("photos")}/${name}/${file}.svg`;
const site = { ...draftPreviewData, siteSettings: deliveryData.siteSettings };
let screen = $state(params.get("screen") ?? "shop");
// Links work as they do on the site: the page changes and the document stays.
const follow = (event: MouseEvent) => {
	if (!(event.target instanceof Element) || !event.target.closest('a[href^="/shop"]')) return;
	event.preventDefault();
	screen = screen === "shop" ? "product" : "shop";
};
const size = { width: 3000, height: 4000 };
// Data that an open tab received from an older release has no size.
if (params.has("unsized")) Object.assign(size, { width: undefined, height: undefined });
const shopData = {
	siteSettings: deliveryData.siteSettings, printSets: [],
	products: [{
		title: "Fixture tapestry", slug: "fixture-tapestry", preview: photo("main", "card"),
		previewSrcset: `${photo("main", "thumb")} 320w, ${photo("main", "card")} 768w`,
		previewWidth: 3000, previewHeight: 4000, price: 12, category: "tapestries", featured: false, inStock: true,
	}],
} satisfies import("../../../src/routes/shop/$types").PageData;
const productData = {
	...site, productType: "v1",
	product: {
		title: "Fixture tapestry", slug: "fixture-tapestry", description: "A fixture.", category: "tapestries",
		price: 12, inStock: true, featured: false,
		images: [{
			full: photo("main", "display-1280"), thumbnail: photo("main", "thumb"), original: photo("main", "display-2560"), alt: "Fixture photo",
			...size,
		}],
	},
} satisfies import("../../../src/routes/shop/[slug]/$types").PageData;
const setData = {
	...printSetData, ...site,
	images: ["one", "two"].map((name) => ({ full: photo(name, "display-1280"), thumb: photo(name, "thumb"), original: photo(name, "display-2560"), alt: name, width: 3000, height: 4000 })),
} satisfies import("../../../src/routes/shop/sets/[slug]/$types").PageData;
</script>

<svelte:document onclick={follow} />
{#if screen === "shop"}<Shop data={shopData} />{:else if screen === "set"}<PrintSet data={setData} />{:else}<Product data={productData} />{/if}
