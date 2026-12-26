// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { toasts } from "$lib/stores/toast.svelte";
import { endsDoubleTap, registerCartFeedback, showCartAddition } from "./cartFeedback";
import { cartUI } from "./cartUI.svelte";

const button = document.createElement("button");
button.getBoundingClientRect = () => new DOMRect(32, 792, 157, 44);
let unregister = () => {};
let now = 0;

const click = (clientX: number, clientY: number, timeStamp: number) => {
	const event = new MouseEvent("click", { clientX, clientY });
	Object.defineProperty(event, "timeStamp", { value: timeStamp });
	return event;
};

beforeEach(() => {
	vi.useFakeTimers();
	// Each test adds well after the previous one.
	now += 10_000;
	vi.spyOn(performance, "now").mockImplementation(() => now);
});

afterEach(() => {
	unregister();
	unregister = () => {};
	cartUI.close();
	toasts.clear();
	vi.useRealTimers();
	vi.restoreAllMocks();
});

it("has the cart open before the feedback starts at the button's centre", () => {
	const seen: unknown[] = [];
	unregister = registerCartFeedback((origin) => {
		seen.push({ origin, open: cartUI.isOpen });
	});
	showCartAddition(button, 1);
	expect(seen).toEqual([{ origin: { x: 110.5, y: 814 }, open: true }]);
});

it("opens the cart when the feedback fails", () => {
	unregister = registerCartFeedback(() => {
		throw new Error("synthetic failure");
	});
	expect(() => showCartAddition(button, 1)).not.toThrow();
	expect(cartUI.isOpen).toBe(true);
});

it("never reopens a cart the buyer closed during the feedback", () => {
	unregister = registerCartFeedback(() => {});
	showCartAddition(button, 1);
	cartUI.close();
	vi.advanceTimersByTime(5000);
	expect(cartUI.isOpen).toBe(false);
	expect(vi.getTimerCount()).toBe(0);
});

it("keeps the cart shut and plays nothing when the line is already full", () => {
	const feedback = vi.fn();
	unregister = registerCartFeedback(feedback);
	showCartAddition(button, 0);
	expect(feedback).not.toHaveBeenCalled();
	expect(cartUI.isOpen).toBe(false);
	expect(toasts.items).toHaveLength(1);
});

it("recognises only a quick second tap where the button was", () => {
	unregister = registerCartFeedback(() => {});
	showCartAddition(button, 1);
	expect(endsDoubleTap(click(110, 799, now + 120))).toBe(true);
	// Input is stamped before a slow page handles the first tap.
	expect(endsDoubleTap(click(110, 799, now - 30))).toBe(true);
	expect(endsDoubleTap(click(356, 488, now + 120))).toBe(false);
	expect(endsDoubleTap(click(110, 799, now + 401))).toBe(false);
});

it("leaves desktop and reduced-motion clicks alone", () => {
	showCartAddition(button, 1);
	expect(cartUI.isOpen).toBe(true);
	expect(endsDoubleTap(click(110, 799, now + 120))).toBe(false);
});
