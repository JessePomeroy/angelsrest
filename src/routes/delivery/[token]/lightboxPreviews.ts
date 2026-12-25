interface HeldPreview {
	image: HTMLImageElement;
	bytes: number;
}

type DeviceHints = Navigator & {
	deviceMemory?: number;
	connection?: { saveData?: boolean; effectiveType?: string };
};

const MIB = 1024 * 1024;

/** Phones, tablets and computers with little memory. */
function isSmallDevice() {
	const { deviceMemory }: DeviceHints = navigator;
	return (deviceMemory ?? 8) <= 4 || matchMedia("(pointer: coarse)").matches;
}

/** Safari keeps the decoded bitmap of every held photo it has drawn: small devices keep the previous, current and next. */
function memoryLimits() {
	return isSmallDevice() ? { count: 3, bytes: 80 * MIB } : { count: 8, bytes: 160 * MIB };
}

/**
 * Small devices wait for a first step. Opening one photo then costs no extra data, which matters
 * most on phones: Safari reports no Save-Data setting and cannot stop a request once it has begun.
 */
function mayPreload(stepped: boolean) {
	const { connection }: DeviceHints = navigator;
	if (connection?.saveData || ["slow-2g", "2g"].includes(connection?.effectiveType ?? ""))
		return false;
	return stepped || !isSmallDevice();
}

/**
 * Keeps recent lightbox photos, and one the client is likely to open next, in page memory.
 *
 * The gallery Worker answers `private, no-store`, so a browser forgets a photo once nothing uses it.
 * While an Image() still refers to it, the lightbox's own <img> can show the same URL without a
 * request, or join a request already under way. Nothing is written to disk, Cache Storage or
 * IndexedDB, and `clear` drops everything. The lightbox <img> never depends on this: anything
 * missing or failed here is simply requested as usual.
 */
export function createLightboxPreviews() {
	/** Least recently shown first. */
	const held = new Map<string, HeldPreview>();
	let loading: { url: string; image: HTMLImageElement } | undefined;
	let current: string | undefined;
	let upcoming: string | undefined;
	let joined: string | undefined;
	let stepped = false;

	function release(image: HTMLImageElement) {
		image.onload = null;
		image.onerror = null;
		image.removeAttribute("src");
	}

	function cancelLoading() {
		if (loading) release(loading.image);
		loading = undefined;
	}

	/** Decoded size is the most a browser can keep for a photo; the transfer size is hidden from the page. */
	function hold(url: string, image: HTMLImageElement) {
		held.set(url, { image, bytes: image.naturalWidth * image.naturalHeight * 4 });
		const limits = memoryLimits();
		let bytes = 0;
		for (const preview of held.values()) bytes += preview.bytes;
		for (const [oldest, preview] of held) {
			// The newest always stays, or an oversized photo would be downloaded twice.
			if (oldest === url || (held.size <= limits.count && bytes <= limits.bytes)) break;
			held.delete(oldest);
			bytes -= preview.bytes;
			release(preview.image);
		}
	}

	function load(url: string) {
		cancelLoading();
		const image = new Image();
		loading = { url, image };
		image.onload = () => {
			loading = undefined;
			hold(url, image);
			preloadUpcoming();
		};
		image.onerror = () => {
			loading = undefined;
		};
		image.src = url;
	}

	function preloadUpcoming() {
		if (!current || !held.has(current)) return;
		if (!upcoming || held.has(upcoming) || loading?.url === upcoming || !mayPreload(stepped))
			return;
		load(upcoming);
	}

	return {
		/** The lightbox moved to `url`; `next` is the photo one more step in the same direction. */
		show(url: string | undefined, next: string | undefined) {
			if (current && url !== current) stepped = true;
			current = url;
			upcoming = next;
			if (loading && loading.url !== url && loading.url !== next) cancelLoading();
			joined = loading?.url === url ? url : undefined;
			const preview = url && held.get(url);
			if (preview) {
				held.delete(url);
				held.set(url, preview);
			}
			preloadUpcoming();
		},
		/** The lightbox <img> finished loading, so holding the photo costs no request. */
		loaded() {
			if (!current) return;
			if (held.has(current)) preloadUpcoming();
			else if (loading?.url !== current) load(current);
		},
		/** True once if the failed photo was sharing a preload's request, which must not count against it. */
		shouldRetry(url: string) {
			const retry = joined === url;
			joined = undefined;
			return retry;
		},
		clear() {
			cancelLoading();
			for (const { image } of held.values()) release(image);
			held.clear();
			current = upcoming = joined = undefined;
			stepped = false;
		},
	};
}
