import { toasts } from "$lib/stores/toast.svelte";
import { MAX_QUANTITY_PER_LINE } from "./cart";
import { cartUI } from "./cartUI.svelte";

type Origin = { x: number; y: number };
type Feedback = (origin: Origin) => void;
let feedback: Feedback | undefined;
let added: { box: DOMRect; time: number } | undefined;

// The mounted liquid nav owns the optional presentation; cart data is already
// committed and the cart is already open before this runs.
export function registerCartFeedback(handler: Feedback) {
	feedback = handler;
	return () => {
		if (feedback === handler) feedback = undefined;
	};
}

// On a phone the open cart covers the button that was just tapped. The second half
// of a double tap must not press whichever cart control now sits under the finger.
export function endsDoubleTap({ clientX: x, clientY: y, timeStamp }: MouseEvent) {
	if (!added || timeStamp - added.time > 400) return false;
	const { left, right, top, bottom } = added.box;
	const slop = 48;
	return x > left - slop && x < right + slop && y > top - slop && y < bottom + slop;
}

export function showCartAddition(source: EventTarget | null, addedQuantity: number) {
	if (addedQuantity <= 0) {
		toasts.show(
			`Your cart already has the limit of ${MAX_QUANTITY_PER_LINE} of this item. Nothing was added.`,
			{ duration: 6000 },
		);
		return;
	}
	// Feedback must never become a dependency of access to the cart, so open it first.
	cartUI.open();
	if (!feedback || !(source instanceof HTMLElement)) return;
	const box = source.getBoundingClientRect();
	added = { box, time: performance.now() };
	try {
		feedback({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
	} catch {
		// The cart is open; only the decoration is lost.
	}
}
