import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createPhotoRetries } from "./photoRetries";

/** Stands in for the browser's Image: setting `src` is one request, answered a little later. */
class FakeImage {
	/** Whether the photo loads. Undefined: no answer ever comes. */
	static answer: (url: string) => boolean | undefined = () => false;
	static requests: Array<{ url: string; at: number }> = [];
	static open = 0;
	static mostOpen = 0;
	onload: (() => void) | null = null;
	onerror: (() => void) | null = null;
	cancelled = false;
	set src(url: string) {
		FakeImage.requests.push({ url, at: performance.now() });
		FakeImage.mostOpen = Math.max(FakeImage.mostOpen, ++FakeImage.open);
		setTimeout(() => {
			const loads = FakeImage.answer(url);
			if (loads === undefined) return;
			FakeImage.open--;
			if (this.cancelled) return;
			if (loads) this.onload?.();
			else this.onerror?.();
		}, 50);
	}
	removeAttribute() {
		this.cancelled = true;
	}
}

let nearby: Set<unknown>;
let report: () => void;
/** Like the browser's, reports an element when it is first observed and after that only when it changes. */
class FakeObserver {
	watched = new Map<unknown, boolean | undefined>();
	constructor(callback: (entries: unknown[]) => void) {
		report = () => {
			const changed = [...this.watched].filter(([target, near]) => near !== nearby.has(target));
			for (const [target] of changed) this.watched.set(target, nearby.has(target));
			callback(changed.map(([target]) => ({ target, isIntersecting: nearby.has(target) })));
		};
	}
	observe(target: unknown) {
		this.watched.set(target, undefined);
	}
	unobserve(target: unknown) {
		this.watched.delete(target);
	}
	disconnect() {
		this.watched.clear();
	}
}

let page = { hidden: false };
let retries: ReturnType<typeof createPhotoRetries>;
const requestsFor = (url: string) =>
	FakeImage.requests.filter((request) => request.url === url).length;
const seconds = (count: number) => vi.advanceTimersByTimeAsync(count * 1000);

/** The page's own <img> failed, so an element now stands in for it. */
function fail(url: string, near = true) {
	const element: Element = Object.create(null);
	retries.failed(url);
	const stop = retries.watch(url)(element);
	if (near) nearby.add(element);
	report();
	return { element, stop: () => stop?.() };
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.spyOn(Math, "random").mockReturnValue(0.5);
	page = { hidden: false };
	nearby = new Set();
	FakeImage.requests = [];
	FakeImage.open = FakeImage.mostOpen = 0;
	FakeImage.answer = () => false;
	vi.stubGlobal("Image", FakeImage);
	vi.stubGlobal("IntersectionObserver", FakeObserver);
	vi.stubGlobal("document", page);
	retries = createPhotoRetries();
});
afterEach(() => {
	retries.clear();
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

test("a photo that is gone gets five more tries, says so after three, and then stays quiet", async () => {
	fail("gone");
	const seen: Array<[number, string | undefined]> = [];
	for (let second = 0; second < 3600; second++) {
		await seconds(1);
		seen.push([requestsFor("gone"), retries.status("gone")]);
	}
	for (const [requests, status] of seen) {
		expect(status).toBe(requests < 3 ? "waiting" : "unavailable");
	}
	expect(requestsFor("gone")).toBe(5);
	expect(vi.getTimerCount()).toBe(0);
});

test("photos come back once the connection does, and are asked for only once more", async () => {
	for (let number = 0; number < 40; number++) fail(`photo-${number}`);
	await seconds(4);
	FakeImage.answer = () => true;
	const before = FakeImage.requests.length;
	await seconds(9);
	expect(FakeImage.requests.length - before).toBe(40);
	for (let number = 0; number < 40; number++) {
		expect(retries.status(`photo-${number}`)).toBeUndefined();
	}
	expect(vi.getTimerCount()).toBe(0);
});

test("requests that never get an answer do not keep the other photos away", async () => {
	for (let number = 0; number < 18; number++) fail(`photo-${number}`);
	FakeImage.answer = () => undefined;
	await seconds(2);
	expect(FakeImage.requests).toHaveLength(6);
	FakeImage.answer = () => true;
	await seconds(32);
	expect(FakeImage.requests).toHaveLength(18);
	for (let number = 6; number < 18; number++) {
		expect(retries.status(`photo-${number}`)).toBeUndefined();
	}
	expect(vi.getTimerCount()).toBe(0);
});

test("a photo that gave up returns after the browser is online again; until then the message stays", async () => {
	fail("photo");
	await seconds(300);
	expect(requestsFor("photo")).toBe(5);
	retries.tryAgain();
	await seconds(0.5);
	expect(retries.status("photo")).toBe("unavailable");
	FakeImage.answer = () => true;
	await seconds(1);
	expect(retries.status("photo")).toBeUndefined();
	expect(requestsFor("photo")).toBe(6);
});

test("one photo that loads brings back those that gave up during a long interruption", async () => {
	for (let number = 0; number < 10; number++) fail(`photo-${number}`);
	const { element } = fail("further-down", false);
	await seconds(300);
	expect(FakeImage.requests).toHaveLength(50);
	FakeImage.answer = () => true;
	await seconds(300);
	expect(FakeImage.requests).toHaveLength(50);
	nearby.add(element);
	report();
	await seconds(2);
	expect(FakeImage.requests).toHaveLength(61);
	expect(retries.status("photo-9")).toBeUndefined();
});

test("photos away from the screen are not asked for until the visitor returns, and then at once", async () => {
	const { element } = fail("photo", false);
	await seconds(600);
	retries.tryAgain();
	await seconds(5);
	expect(FakeImage.requests).toEqual([]);
	// Other photos keep loading as the visitor scrolls; that must not make this one wait again.
	retries.tryAgain();
	FakeImage.answer = () => true;
	nearby.add(element);
	report();
	await seconds(0.1);
	expect(retries.status("photo")).toBeUndefined();
});

test("scrolling back to a photo that gave up tries it again", async () => {
	const { element } = fail("photo");
	await seconds(300);
	expect(requestsFor("photo")).toBe(5);
	FakeImage.answer = () => true;
	nearby.delete(element);
	report();
	await seconds(300);
	expect(requestsFor("photo")).toBe(5);
	nearby.add(element);
	report();
	await seconds(1.5);
	expect(retries.status("photo")).toBeUndefined();
	expect(requestsFor("photo")).toBe(6);
});

test("a hidden tab asks for nothing, and the photos return when it is shown", async () => {
	fail("photo");
	page.hidden = true;
	retries.tryAgain();
	await seconds(3600);
	expect(FakeImage.requests).toEqual([]);
	page.hidden = false;
	FakeImage.answer = () => true;
	retries.tryAgain();
	await seconds(1.5);
	expect(retries.status("photo")).toBeUndefined();
	expect(FakeImage.requests).toHaveLength(1);
});

test("worst case: 5,000 lost photos and a signal that returns every second for an hour", async () => {
	// Forty photos are within reach; the visitor moves on to the next forty every minute.
	const lost = Array.from({ length: 5000 }, (_, number) => fail(`photo-${number}`, number < 40));
	for (let second = 0; second < 3600; second++) {
		if (second % 60 === 0) {
			nearby = new Set(
				lost.slice((second / 60) * 40, (second / 60 + 1) * 40).map(({ element }) => element),
			);
			report();
		}
		retries.tryAgain();
		await seconds(1);
	}
	expect(FakeImage.mostOpen).toBe(6);
	const counts = new Map<string, number>();
	for (const { url } of FakeImage.requests) counts.set(url, (counts.get(url) ?? 0) + 1);
	expect(counts.size).toBe(2400);
	expect(Math.max(...counts.values())).toBeLessThanOrEqual(14);
});

test("worst case for one photo: always on screen while the signal returns every second for an hour", async () => {
	fail("photo");
	for (let second = 0; second < 3600; second++) {
		retries.tryAgain();
		await seconds(1);
	}
	expect(requestsFor("photo")).toBeLessThanOrEqual(50);
});

test("leaving the gallery cancels everything", async () => {
	for (let number = 0; number < 10; number++) fail(`photo-${number}`);
	await seconds(1.02);
	expect(FakeImage.open).toBeGreaterThan(0);
	const before = FakeImage.requests.length;
	FakeImage.answer = () => true;
	retries.clear();
	retries.tryAgain();
	await seconds(600);
	expect(FakeImage.requests).toHaveLength(before);
	expect(retries.status("photo-0")).toBeUndefined();
	expect(vi.getTimerCount()).toBe(0);
});
