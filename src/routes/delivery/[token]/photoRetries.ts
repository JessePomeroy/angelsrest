import { tick } from "svelte";
import type { Attachment } from "svelte/attachments";
import { SvelteMap } from "svelte/reactivity";

/** The wait before each try in a round, give or take a quarter so photos do not all ask at once. */
const WAITS_MS = [1_000, 3_000, 6_000, 12_000, 24_000];
/** A short interruption passes without a message; a photo that is really gone says so in about ten seconds. */
const TRIES_BEFORE_MESSAGE = 3;
/** Every request makes the gallery Worker check access again, so few run at the same time. */
const MAX_LOADING = 6;
/** A request without an answer keeps running after this, but no longer keeps other photos waiting. */
const SLOT_MS = 30_000;
/** The least time between the starts of two rounds for one photo. Doubles with every round. */
const FIRST_ROUND_GAP_MS = 5_000;

interface FailedPhoto {
	url: string;
	/** Tries made in this round. */
	tries: number;
	/** Tries made in all rounds. */
	failures: number;
	dueAt: number;
	/** When another round is wanted, because the connection may be back. */
	againAt: number;
	/** When another round is allowed. */
	nextRoundAt: number;
	roundGap: number;
}

function timeOfTry(attempt: number) {
	return performance.now() + WAITS_MS[attempt] * (0.75 + Math.random() / 2);
}

/**
 * Brings back photos that failed to load, without the visitor reloading the page.
 *
 * An <img> error never says why it failed, and the Worker's answer would not settle it either: it
 * also refuses when it could not check access in time. So every failure gets the same few tries, and
 * a photo that is gone or refused ends in the message after them.
 *
 * Tries happen out of sight, at the unchanged address. The page keeps what it shows until a photo
 * has loaded; its own <img> then takes that photo over without a second request. Only photos within
 * half a screen of the visible part are tried, and none while the tab is hidden.
 */
export function createPhotoRetries() {
	const failed = new Map<string, FailedPhoto>();
	const shown = new SvelteMap<string, "waiting" | "unavailable">();
	const loading = new Map<FailedPhoto, HTMLImageElement>();
	const slots = new Map<FailedPhoto, ReturnType<typeof setTimeout>>();
	const watched = new Map<Element, FailedPhoto>();
	const near = new Map<Element, FailedPhoto>();
	let observer: IntersectionObserver | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;

	function run() {
		clearTimeout(timer);
		if (document.hidden) return;
		const now = performance.now();
		let wakeAt = Number.POSITIVE_INFINITY;
		for (const photo of near.values()) {
			if (loading.has(photo) || !failed.has(photo.url)) continue;
			const roundAt = Math.max(photo.againAt, photo.nextRoundAt);
			if (roundAt <= now) {
				photo.tries = 0;
				photo.dueAt = now;
				photo.againAt = Number.POSITIVE_INFINITY;
				photo.nextRoundAt = now + photo.roundGap;
				photo.roundGap *= 2;
			}
			if (photo.dueAt > now) wakeAt = Math.min(wakeAt, photo.dueAt, roundAt);
			else if (slots.size < MAX_LOADING) load(photo);
		}
		if (wakeAt < Number.POSITIVE_INFINITY) timer = setTimeout(run, wakeAt - now);
	}

	function load(photo: FailedPhoto) {
		// Safari answers the same <img> with the earlier failure; a new Image always asks again.
		const image = new Image();
		loading.set(photo, image);
		slots.set(
			photo,
			setTimeout(() => {
				slots.delete(photo);
				run();
			}, SLOT_MS),
		);
		image.onload = async () => {
			failed.delete(photo.url);
			shown.delete(photo.url);
			// Browsers share a loaded photo only while something still refers to it.
			await tick();
			release(photo, image);
			tryAgain();
		};
		image.onerror = () => {
			release(photo, image);
			photo.tries++;
			photo.failures++;
			if (photo.failures === TRIES_BEFORE_MESSAGE) shown.set(photo.url, "unavailable");
			photo.dueAt =
				photo.tries < WAITS_MS.length ? timeOfTry(photo.tries) : Number.POSITIVE_INFINITY;
			run();
		};
		image.src = photo.url;
	}

	function wantRound(photo: FailedPhoto) {
		if (photo.againAt === Number.POSITIVE_INFINITY) photo.againAt = timeOfTry(0);
	}

	function tryAgain() {
		if (document.hidden) return;
		for (const photo of failed.values()) wantRound(photo);
		run();
	}

	function release(photo: FailedPhoto, image: HTMLImageElement) {
		image.onload = null;
		image.onerror = null;
		if (loading.get(photo) !== image) return;
		loading.delete(photo);
		clearTimeout(slots.get(photo));
		slots.delete(photo);
	}

	function updateNear(entries: IntersectionObserverEntry[]) {
		for (const { target, isIntersecting } of entries) {
			const photo = watched.get(target);
			if (photo && isIntersecting) {
				near.set(target, photo);
				// The visitor came back to a photo that had given up.
				if (photo.tries === WAITS_MS.length) wantRound(photo);
			} else near.delete(target);
		}
		run();
	}

	return {
		/** What to show in place of a photo that failed: nothing yet, or the message. */
		status: (url: string) => shown.get(url),
		/** The page's own <img> for `url` failed. */
		failed(url: string) {
			if (failed.has(url)) return;
			failed.set(url, {
				url,
				tries: 0,
				failures: 0,
				dueAt: timeOfTry(0),
				againAt: Number.POSITIVE_INFINITY,
				nextRoundAt: performance.now() + FIRST_ROUND_GAP_MS,
				roundGap: FIRST_ROUND_GAP_MS * 2,
			});
			shown.set(url, "waiting");
		},
		/** Goes on the element standing in for the photo; the photo is tried while that is near the screen. */
		watch(url: string): Attachment {
			return (element) => {
				const photo = failed.get(url);
				if (!photo) return;
				observer ??= new IntersectionObserver(updateNear, { rootMargin: "50% 0px" });
				watched.set(element, photo);
				observer.observe(element);
				return () => {
					observer?.unobserve(element);
					watched.delete(element);
					near.delete(element);
				};
			};
		},
		/** The connection works or may be back: a photo loaded, the browser is online, or the tab is shown. */
		tryAgain,
		clear() {
			clearTimeout(timer);
			for (const [photo, image] of loading) {
				release(photo, image);
				image.removeAttribute("src");
			}
			observer?.disconnect();
			observer = undefined;
			failed.clear();
			shown.clear();
			watched.clear();
			near.clear();
		},
	};
}
