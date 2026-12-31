<script lang="ts">
import PortalHarness from "./PortalHarness.svelte";
import ShopHarness from "./ShopHarness.svelte";
import ProductHarness from "./ProductHarness.svelte";
import ProductPhotoHarness from "./ProductPhotoHarness.svelte";
import StickyHarness from "./StickyHarness.svelte";
import CheckoutHarness from "./CheckoutHarness.svelte";
import CartHarness from "./CartHarness.svelte";
import BlogHarness from "./BlogHarness.svelte";
import ContentHarness from "./ContentHarness.svelte";
import SiteChrome from "./SiteChrome.svelte";
import LiquidDetailsHarness from "./LiquidDetailsHarness.svelte";
import MotionHarness from "./MotionHarness.svelte";
import PrintHarness from "./PrintHarness.svelte";
import DeliveryDownloadHarness from "./DeliveryDownloadHarness.svelte";
import DeliveryPasswordHarness from "./DeliveryPasswordHarness.svelte";
import BookingHarness from "./BookingHarness.svelte";
import TurnstileHarness from "./TurnstileHarness.svelte";
import Orders from "../../../src/routes/orders/+page.svelte";
import ContactForm from "../../../src/lib/components/ContactForm.svelte";
import ThemeOwnership from "./ThemeOwnership.svelte";
import MobileNav from "../../../src/lib/components/MobileNav.svelte";
import BottomNav from "../../../src/lib/components/BottomNav.svelte";
import { page as fixturePage } from "./state.svelte";
import PrintSet from "../../../src/routes/shop/sets/[slug]/+page.svelte";
import CheckoutCancel from "../../../src/routes/checkout/cancel/+page.svelte";
import ThemeSwitcher from "../../../src/lib/components/ThemeSwitcher.svelte";
import CartDrawer from "../../../src/lib/components/cart/CartDrawer.svelte";
import DeliveryGallery from "../../../src/routes/delivery/[token]/+page.svelte";
import { cart } from "../../../src/lib/shop/cart.svelte";
import { cartUI } from "../../../src/lib/shop/cartUI.svelte";
import { deliveryData, preview, printSetData } from "./data";

const params = new URLSearchParams(window.location.search);
const fixture = params.get("fixture") ?? (window.location.pathname === "/blog" ? "blog" : "cart");
const setData = { ...printSetData, printSet: { ...printSetData.printSet, inStock: params.get("stock") !== "false" } };
document.documentElement.dataset.timePeriod = "afternoon";

if (params.get("populated") === "true") {
	cart.add({
		productSlug: "fixture-print",
		type: "print",
		title: "Fixture print",
		imageUrl: preview,
		quantity: 1,
		unitPriceCents: 2500,
	});
}
</script>

{#if fixture === "gmail-connection"}
  {#await import("./GmailConnectionHarness.svelte")}<p>Loading Gmail result…</p>{:then component}<component.default />{/await}
{:else if fixture === "commerce-intake"}
  {#await import("./CommerceIntakeHarness.svelte")}<p>Loading intake fixture…</p>{:then component}<component.default />{/await}
{:else if fixture === "platform-release-status"}
  {#await import("./PlatformReleaseStatusHarness.svelte")}<p>Loading release status fixture…</p>{:then component}<component.default />{/await}
{:else if fixture === "platform-client-create"}
  {#await import("./PlatformClientCreateHarness.svelte")}<p>Loading platform client fixture…</p>{:then component}<component.default />{/await}
{:else if fixture === "client-print-refunds"}
  {#await import("./ClientPrintRefundHarness.svelte")}<p>Loading refund fixture…</p>{:then component}<component.default />{/await}
{:else if fixture === "lumaprints-setup"}
  {#await import("./LumaPrintsSetupHarness.svelte")}
    <p>Loading LumaPrints setup fixture…</p>
  {:then component}
    <component.default />
  {/await}
{:else if fixture === "stripe-setup"}
  {#await import("./StripeSetupHarness.svelte")}
    <p>Loading Stripe setup fixture…</p>
  {:then component}
    <component.default />
  {/await}
{:else if fixture === "invoice-verification"}
  {#await import("./InvoiceVerificationHarness.svelte")}<p>Loading invoice fixture…</p>{:then component}<component.default />{/await}
{:else if fixture === "portal-css"}
  <PortalHarness />
{:else if fixture === "shop"}
  <ShopHarness />
{:else if fixture === "product-photo"}
  <ProductPhotoHarness />
{:else if fixture === "product-css"}
  <ProductHarness />
{:else if fixture === "sticky"}
  <StickyHarness />
{:else if fixture === "checkout-css"}
  <CheckoutHarness />
{:else if fixture === "cart-css"}
  <CartHarness />
{:else if fixture === "blog"}
  <BlogHarness />
{:else if fixture === "content"}
	<ContentHarness />
{:else if fixture === "chrome"}
	<SiteChrome />
{:else if fixture === "liquid-details"}
	<LiquidDetailsHarness />
{:else if fixture === "motion"}
	<MotionHarness />
{:else if fixture === "print"}
	<PrintHarness />
{:else if fixture === "delivery-downloads"}
	<DeliveryDownloadHarness />
{:else if fixture === "delivery-password"}
	<DeliveryPasswordHarness />
{:else if fixture === "booking"}
	<BookingHarness />
{:else if fixture === "turnstile"}
	<TurnstileHarness />
{:else if fixture === "orders"}
	<Orders data={{ siteUrl: "angelsrest.online", siteName: "Angel's Rest" }} />
{:else if fixture === "contact"}
	<ThemeSwitcher />
	<ContactForm />
{:else if fixture === "ownership"}
	<ThemeOwnership />
{:else if fixture === "liquid-navigation"}
	<MobileNav />
	<CartDrawer />
{:else if fixture === "navigation"}
	<ThemeSwitcher />
	<label>Current path <input value={fixturePage.url.pathname} oninput={(event) => { fixturePage.url = new URL(event.currentTarget.value, "http://127.0.0.1:5196"); }} /></label>
	<BottomNav />
{:else if fixture === "liquid-shop"}
	<PrintSet data={setData} />
	<MobileNav />
	<CartDrawer />
{:else if fixture === "set"}
	<ThemeSwitcher />
	<PrintSet data={setData} />
	<CartDrawer />
{:else if fixture === "theme"}
	<ThemeSwitcher />
	<CheckoutCancel />
	<button type="button" onclick={() => cartUI.open()}>Open cart</button>
	<CartDrawer />
{:else if fixture === "cart"}
	<button type="button" onclick={() => cartUI.open()}>Open cart</button>
	<a href="#outside">Outside link</a>
	<CartDrawer />
{:else if fixture === "delivery"}
	<DeliveryGallery data={deliveryData} form={null} />
{/if}
