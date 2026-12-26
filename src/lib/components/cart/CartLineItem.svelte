<!--
  CartLineItem — single row in the cart drawer or full cart page.

  Renders thumbnail, title, paper + size, qty controls (- N +), per-line
  subtotal, and a remove button. Reused across both `CartDrawer.svelte` and
  `/cart/+page.svelte` so spacing/typography stay consistent.

  Quantity controls expose the shared per-line limit; the store still enforces it.

  For print sets (`item.type === "set"`) the thumbnail shows the first image
  with a small "+N" badge if there are more images in the set.
-->

<script lang="ts">
import { MinusIcon, PlusIcon } from "@lucide/svelte";
import { type CartItem, MAX_QUANTITY_PER_LINE } from "$lib/shop/cart";
import { getFrame, V2_FRAME_OPTIONS } from "@jessepomeroy/print-catalog";
import { cart } from "$lib/shop/cart.svelte";
import { cartThumbnail } from "$lib/shop/cartThumbnail";
import { formatCents } from "$lib/utils/format";

interface Props {
	item: CartItem;
	/** "drawer" tightens spacing for the side panel; "page" gives more room. */
	variant?: "drawer" | "page";
	onNavigate?: () => void;
	onRemoved?: () => void;
}

let { item, variant = "drawer", onNavigate, onRemoved }: Props = $props();

const lineSubtotal = $derived(item.unitPriceCents * item.quantity);
const frameLabel = $derived(
	(getFrame(item.frameValue ?? "") ?? V2_FRAME_OPTIONS.find(frame => frame.subcategoryId === item.frameSubcategoryId))?.label,
);
const productHref = $derived.by(() => {
	const path = `/shop/${item.type === "set" ? "sets/" : ""}${item.productSlug}`;
	if (!item.paperSlug || !item.sizeSlug) return path;
	const params = new URLSearchParams({ paper: item.paperSlug, size: item.sizeSlug,
		border: item.borderWidthValue ?? "none", frame: item.frameValue ?? "none" });
	return `${path}?${params}`;
});

function decrement() {
	if (item.quantity === 1) return remove();
	cart.updateQuantity(item.id, item.quantity - 1);
}

function increment() {
	cart.updateQuantity(item.id, item.quantity + 1);
}

function remove() {
	cart.remove(item.id);
	onRemoved?.();
}

let failedImageUrl = $state<string>();
const thumbnail = $derived(
	item.imageUrl === failedImageUrl ? null : cartThumbnail(item.imageUrl),
);
// Matches the .thumbnail widths below; pictures are drawn at the full box width.
const thumbnailSizes = $derived(
	variant === "page" ? "(min-width: 48rem) 96px, 80px" : "64px",
);

const extraImageCount = $derived(
	item.type === "set" && item.imageUrls ? item.imageUrls.length - 1 : 0,
);
</script>

<div
  class="cart-line" class:page-line={variant === "page"}
>
  <!-- Thumbnail -->
  <div
    class="thumbnail"
  >
    {#if item.imageUrl}
      <!-- A new element per source: Safari refetches for each attribute changed on an existing one. -->
      {#key thumbnail?.src}
        <img
          sizes={thumbnail ? thumbnailSizes : undefined}
          srcset={thumbnail?.srcset}
          src={thumbnail?.src ?? item.imageUrl}
          alt={item.title}
          loading="lazy"
          onerror={() => (failedImageUrl = item.imageUrl)}
          class="product-image"
        />
      {/key}
    {/if}
    {#if extraImageCount > 0}
      <span
        aria-hidden="true"
        class="extra-images"
      >
        +{extraImageCount}
      </span>
    {/if}
  </div>

  <!-- Body -->
  <div class="line-body">
    <!--
      Block layout is required for the title to actually clip — anchors are
      `display: inline` by default, where overflow/text-ellipsis are
      no-ops. Without this, a long product title (e.g. the godzilla
      tapestry) overflows its parent flex column, pushes the price + remove
      button off-screen, AND inflates the page width past the viewport
      so the order summary below also clips.
    -->
    <a
      href={productHref}
      onclick={onNavigate}
      class="product-title"
    >
      {item.title}
    </a>
    {#if item.paperName && item.paperWidth && item.paperHeight}
      <div class="print-details">
        {item.paperName} · {item.paperWidth}×{item.paperHeight}{item.canvasSubcategoryId ? ' · canvas' : ''}{item.borderWidth ? ` · ${item.borderWidth}" border` : ''}{item.frameSubcategoryId ? ` · ${frameLabel ?? 'framed'}` : ''}
      </div>
    {/if}

    <div class="line-total">
      <span class="line-total-label">item total</span>
      {formatCents(lineSubtotal)}
    </div>

    <div class="line-controls">
      <!-- Qty controls -->
      <div
        class="quantity-controls"
      >
        <button
          type="button"
          onclick={decrement}
          aria-label="Decrease quantity"
          class="quantity-button"
        >
          <MinusIcon size="0.75rem" />
        </button>
        <span
          class="quantity"
          aria-live="polite"
        >
          {item.quantity}
        </span>
        <button
          type="button"
          onclick={increment}
          disabled={item.quantity >= MAX_QUANTITY_PER_LINE}
          aria-label="Increase quantity"
          class="quantity-button"
        >
          <PlusIcon size="0.75rem" />
        </button>
      </div>

      <button
        type="button"
        onclick={remove}
        aria-label={`Remove ${item.title}`}
        class="remove-button"
      >
        remove
      </button>
    </div>
    {#if item.quantity >= MAX_QUANTITY_PER_LINE}
      <p class="quantity-limit" role="status">Limit of {MAX_QUANTITY_PER_LINE} per item reached</p>
    {/if}
  </div>
</div>

<style>
  @layer components {
    .cart-line { display: flex; gap: 0.75rem; padding-block: 1rem; border-bottom: 1px solid; border-color: color-mix(in oklab, var(--color-surface-500) 15%, transparent); }
    .thumbnail { position: relative; flex-shrink: 0; width: 4rem; height: 4rem; overflow: hidden; border-radius: 0.375rem; background-color: color-mix(in oklab, var(--color-surface-500) 10%, transparent); }
    .product-image { width: 100%; height: 100%; object-fit: cover; }
    .extra-images { position: absolute; bottom: 0; right: 0; padding-inline: 0.25rem; padding-block: 0.125rem; font-size: 10px; font-weight: 500; background-color: color-mix(in oklab, oklch(21% 0.034 264.665) 80%, transparent); color: var(--color-surface-50); border-top-left-radius: 0.375rem; }
    .line-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 0.25rem; }
    .product-title { display: block; font-size: var(--text-sm); line-height: var(--text-sm--line-height); font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; line-height: 1.25; }
    @media (hover: hover) { .product-title:hover { text-decoration-line: underline; } }
    .print-details, .quantity-limit { font-size: var(--text-xs); line-height: var(--text-xs--line-height); color: var(--color-surface-700); overflow-wrap: anywhere; }
    :global(.dark) .quantity-limit { color: var(--color-surface-300); }
    :global(.dark) .print-details { color: var(--color-surface-300); }
    .line-controls { display: flex; align-items: center; justify-content: space-between; margin-top: 0.25rem; }
    .quantity-controls { display: flex; align-items: center; border: 1px solid; border-color: color-mix(in oklab, var(--color-surface-500) 30%, transparent); border-radius: 0.375rem; overflow: hidden; }
    .quantity-button { min-width: 44px; min-height: 44px; display: grid; place-items: center; padding: 0.5rem; transition-property: color, background-color, border-color, outline-color, text-decoration-color, fill, stroke; transition-timing-function: cubic-bezier(0.4, 0, 0.2, 1); transition-duration: 150ms; }
    .quantity-button:disabled { opacity: 0.45; cursor: not-allowed; }
    @media (hover: hover) { .quantity-button:hover { background-color: color-mix(in oklab, var(--color-surface-500) 10%, transparent); } }
    .quantity { padding-inline: 0.5rem; font-size: var(--text-sm); line-height: var(--text-sm--line-height); font-variant-numeric: tabular-nums; min-width: 1.5rem; text-align: center; }
    .line-total-label { color: var(--color-surface-700); font-size: var(--text-xs); margin-right: 0.375rem; }
    :global(.dark) .line-total-label { color: var(--color-surface-300); }
    .line-total { font-size: var(--text-sm); line-height: var(--text-sm--line-height); font-weight: 500; font-variant-numeric: tabular-nums; }
    .remove-button { flex-shrink: 0; min-height: 44px; padding-inline: 0.5rem; font-size: var(--text-xs); text-decoration: underline; text-underline-offset: 0.2em; color: var(--color-surface-700); transition-property: color, background-color, border-color, outline-color, text-decoration-color, fill, stroke; transition-timing-function: cubic-bezier(0.4, 0, 0.2, 1); transition-duration: 150ms; }
    :global(.dark) .remove-button { color: var(--color-surface-200); }
    @media (hover: hover) { .remove-button:hover { text-decoration-thickness: 2px; } }
    .page-line { padding-block: 1.25rem; }
    .page-line .thumbnail { width: 5rem; height: 5rem; }
    @media (min-width: 48rem) { .page-line .thumbnail { width: 6rem; height: 6rem; } }
  }
</style>
