import { deserialize } from "$app/forms";

export type SavedOrder = {
	fulfillment: "unavailable" | "digital" | "physical" | "mixed";
	downloadItems: number[];
};

// Quick at first, when a late order usually lands, then slower: 90 seconds in all.
const WAIT_SECONDS = [1, 1, 2, 2, 3, 4, 5, 7, 10, 15, 20, 20];
const REQUEST_LIMIT_MS = 8_000;

/** Resolves to the order once it is saved, or null when it is not there yet. */
async function readSavedOrder(sessionId: string, signal: AbortSignal) {
	// Relative, so the session id stays in the body and out of this request's URL.
	const response = await fetch("?/fulfillment", {
		method: "POST",
		headers: { accept: "application/json" },
		body: new URLSearchParams({ session_id: sessionId }),
		signal,
	});
	const result = deserialize<SavedOrder, undefined>(await response.text());
	if (result.type === "failure" && result.status === 403) return "refused";
	return result.type === "success" ? (result.data ?? null) : null;
}

/**
 * Look for a paid order that was not saved yet when the page loaded. `finish`
 * runs once: with the order, or without it after the last check. Nothing runs
 * while the page is hidden; showing it again checks at once. A failed check
 * counts as "not there yet". Returns a function that stops everything.
 */
export function watchForOrder(sessionId: string, finish: (order?: SavedOrder) => void) {
	let checks = 0;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let current: AbortController | undefined;

	function pause() {
		clearTimeout(timer);
		current?.abort();
		current = undefined;
	}

	function stop() {
		pause();
		document.removeEventListener("visibilitychange", onVisibilityChange);
	}

	function waitForNext() {
		if (checks < WAIT_SECONDS.length) {
			timer = setTimeout(check, WAIT_SECONDS[checks] * 1000);
		} else {
			stop();
			finish();
		}
	}

	async function check() {
		checks += 1;
		const request = new AbortController();
		current = request;
		const limit = setTimeout(() => request.abort(), REQUEST_LIMIT_MS);
		const order = await readSavedOrder(sessionId, request.signal).catch(() => null);
		clearTimeout(limit);
		if (current !== request) return; // Hidden or stopped meanwhile.
		if (!order) return waitForNext();
		stop();
		finish(order === "refused" ? undefined : order);
	}

	function onVisibilityChange() {
		pause();
		if (!document.hidden) void check();
	}

	document.addEventListener("visibilitychange", onVisibilityChange);
	if (!document.hidden) waitForNext();
	return stop;
}
