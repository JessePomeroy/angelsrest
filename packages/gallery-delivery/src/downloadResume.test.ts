import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveGalleryImagesToDirectory } from "./downloadDestination";
import type { GalleryDownloadImage } from "./downloadPlan";
import { runPreparedZipDownload, savePreparedZipArchiveResponseToFile } from "./preparedZip";

const CHUNK = 10;
const ARCHIVE = "https://gallery.example/archive.zip";

function content(seed: number, size = 10 * CHUNK) {
	return Uint8Array.from({ length: size }, (_, index) => (index * 31 + seed * 97 + (index >> 8)) % 251);
}

async function sha256(bytes?: Uint8Array) {
	if (!bytes) return "no file";
	return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes.slice())).join();
}

/** Repeatable pseudo-random integers from 0 up to, not including, the limit. */
function randomNumbers(seed: number) {
	let state = seed;
	return (limit: number) => {
		state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
		return Math.floor((state / 2 ** 32) * limit);
	};
}

type Stored = { bytes: Uint8Array; etag: string | null };

/** Answers like the gallery Worker: strong ETags, If-Range, 206/200/416, and HEAD. */
function gallery(files: Record<string, Stored>) {
	const drops: Array<{ url: string; at: number; clean?: boolean; then?: () => void }> = [];
	const requests: Array<{ url: string; method: string; range: string | null; status: number }> = [];
	const state = {
		online: true,
		sentBytes: 0,
		respond: null as null | (() => Response | null),
		describe: null as null | ((response: Response) => void),
		ignoreRange: false,
	};

	const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		init?.signal?.throwIfAborted();
		if (!state.online) throw new TypeError("Failed to fetch");
		const method = init?.method ?? "GET";
		const requestHeaders = new Headers(init?.headers);
		const range = requestHeaders.get("range");
		const custom = range ? state.respond?.() : null;
		if (custom) {
			requests.push({ url, method, range, status: custom.status });
			return custom;
		}
		const { bytes, etag } = files[url];
		const ifRange = requestHeaders.get("if-range");
		const ranged = range && !state.ignoreRange && (!ifRange || ifRange === etag);
		const start = ranged ? Number(/^bytes=(\d+)-$/.exec(range)?.[1]) : 0;
		const status = start >= bytes.byteLength ? 416 : start > 0 ? 206 : 200;
		requests.push({ url, method, range, status });
		const headers = new Headers({ "content-length": String(bytes.byteLength - start) });
		if (etag) headers.set("etag", etag);
		if (status === 206) {
			headers.set("content-range", `bytes ${start}-${bytes.byteLength - 1}/${bytes.byteLength}`);
		}
		if (method === "HEAD" || status === 416) return new Response(null, { status, headers });

		let offset = start;
		const body = new ReadableStream<Uint8Array>(
			{
				pull(controller) {
					const drop = drops[0];
					if (drop?.url === url && offset >= drop.at) {
						drops.shift();
						drop.then?.();
						if (drop.clean) controller.close();
						else controller.error(new TypeError("network error"));
						return;
					}
					if (offset >= bytes.byteLength) return controller.close();
					const stop = drop?.url === url ? Math.min(drop.at, offset + CHUNK) : offset + CHUNK;
					const chunk = bytes.slice(offset, stop);
					offset += chunk.byteLength;
					state.sentBytes += chunk.byteLength;
					controller.enqueue(chunk);
				},
			},
			{ highWaterMark: 0 },
		);
		const response = new Response(body, { status, headers });
		state.describe?.(response);
		return response;
	});
	return { drops, fetch, files, requests, state };
}

type DiskFile = { bytes: Uint8Array; lastModified: number };

/** A folder on disk: a writable's bytes replace the file only when it closes. */
function folder(initial: Record<string, Uint8Array> = {}) {
	let clock = 1;
	const files = new Map<string, DiskFile>();
	const put = (name: string, bytes: Uint8Array) => files.set(name, { bytes, lastModified: clock++ });
	for (const [name, bytes] of Object.entries(initial)) put(name, bytes);
	const hooks = { write: async () => {}, abort: () => {} };

	const fileHandle = (name: string) => ({
		async getFile() {
			const file = files.get(name);
			if (!file) throw new DOMException("Missing", "NotFoundError");
			return { size: file.bytes.byteLength, lastModified: file.lastModified };
		},
		async createWritable() {
			let pending: Blob[] = [];
			return {
				async write(data: Blob | BufferSource | string) {
					await hooks.write();
					pending.push(new Blob([data]));
				},
				async truncate(size: number) {
					pending = [new Blob(pending).slice(0, size)];
				},
				async close() {
					put(name, new Uint8Array(await new Blob(pending).arrayBuffer()));
				},
				async abort() {
					hooks.abort();
				},
			};
		},
	});
	const handle = () => {
		const directory = {
			files,
			async isSameEntry(other: unknown) {
				return (other as { files?: unknown }).files === files;
			},
			async getFileHandle(name: string, options?: { create?: boolean }) {
				if (!files.has(name)) {
					if (!options?.create) throw new DOMException("Missing", "NotFoundError");
					put(name, new Uint8Array(0));
				}
				return fileHandle(name);
			},
			async removeEntry(name: string) {
				files.delete(name);
			},
		};
		return directory;
	};
	return { fileHandle, files, handle, hooks, names: () => [...files.keys()], put };
}

type Gallery = ReturnType<typeof gallery>;
type Folder = ReturnType<typeof folder>;

type Connection = "connected" | "reconnecting" | "offline";

function browser(source: Gallery) {
	return Object.assign(new EventTarget(), {
		fetch: source.fetch,
		navigator: { onLine: true },
	});
}

/** Runs a save to completion while its reconnection waits elapse instantly. */
async function settle<T>(saving: Promise<T>) {
	let settled = false;
	const outcome = saving.then(
		(value) => ({ value, error: undefined }),
		(error: unknown) => ({ value: undefined, error }),
	);
	void outcome.then(() => {
		settled = true;
	});
	while (!settled) await vi.advanceTimersByTimeAsync(1000);
	return outcome;
}

function saveArchive(source: Gallery, disk: Folder, options: { signal?: AbortSignal } = {}) {
	const progress: number[] = [];
	const connections: Connection[] = [];
	const window = browser(source);
	const saving = savePreparedZipArchiveResponseToFile({
		archiveFile: { file: disk.fileHandle("gallery.zip"), filename: "gallery.zip" },
		url: ARCHIVE,
		window: window as unknown as Window & typeof globalThis,
		onConnection: (connection) => connections.push(connection),
		onProgress: ({ savedBytes }) => progress.push(savedBytes),
		...options,
	});
	return { connections, progress, saving, window };
}

function saveFolder(
	source: Gallery,
	disk: Folder,
	images: GalleryDownloadImage[],
	signal?: AbortSignal,
) {
	const progress: number[] = [];
	const saving = saveGalleryImagesToDirectory({
		images,
		// The picker returns a new handle every time, as browsers do.
		window: Object.assign(browser(source), {
			showDirectoryPicker: async () => disk.handle(),
		}) as unknown as Window & typeof globalThis,
		onProgress: ({ completed }) => progress.push(completed),
		signal,
	});
	return { progress, saving };
}

function photos(count: number, filename = (index: number) => `photo-${index}.jpg`) {
	const files: Record<string, Stored> = {};
	const images = Array.from({ length: count }, (_, index) => {
		const downloadUrl = `https://gallery.example/${index}`;
		files[downloadUrl] = { bytes: content(index), etag: `"photo-${index}"` };
		return { downloadUrl, filename: filename(index), r2Key: `key-${index}`, sizeBytes: 10 * CHUNK };
	});
	return { images, source: gallery(files) };
}

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
	vi.useRealTimers();
});

describe("prepared archive resume", () => {
	const archive = content(1, 100 * CHUNK);
	const replacement = content(2, 90 * CHUNK);
	const stored = () => gallery({ [ARCHIVE]: { bytes: archive, etag: '"v1"' } });

	it.each([10, 50, 95])("continues from the received bytes after a drop at %i percent", async (at) => {
		const source = stored();
		const disk = folder();
		source.drops.push({ url: ARCHIVE, at: at * CHUNK });

		const { progress, saving } = saveArchive(source, disk);
		expect((await settle(saving)).error).toBeUndefined();

		expect(disk.files.get("gallery.zip")?.bytes).toEqual(archive);
		expect(source.state.sentBytes).toBe(archive.byteLength);
		expect(source.requests.map(({ range, status }) => [range, status])).toEqual([
			[null, 200],
			[`bytes=${at * CHUNK}-`, 206],
		]);
		expect(new Headers(source.fetch.mock.calls[1][1]?.headers).get("if-range")).toBe('"v1"');
		expect(progress).toEqual([...progress].sort((a, b) => a - b));
		expect(progress.at(-1)).toBe(archive.byteLength);
	});

	it("continues through repeated drops and a response that ends early without an error", async () => {
		const source = stored();
		const disk = folder();
		source.drops.push(
			{ url: ARCHIVE, at: 30 * CHUNK },
			{ url: ARCHIVE, at: 60 * CHUNK, clean: true },
			{ url: ARCHIVE, at: 99 * CHUNK },
		);
		expect((await settle(saveArchive(source, disk).saving)).error).toBeUndefined();
		expect(disk.files.get("gallery.zip")?.bytes).toEqual(archive);
		expect(source.state.sentBytes).toBe(archive.byteLength);
	});

	it("finishes when the connection fails after the last byte", async () => {
		const source = stored();
		const disk = folder();
		source.drops.push({ url: ARCHIVE, at: archive.byteLength });
		expect((await settle(saveArchive(source, disk).saving)).error).toBeUndefined();
		expect(disk.files.get("gallery.zip")?.bytes).toEqual(archive);
		expect(source.fetch).toHaveBeenCalledTimes(1);
	});

	it("starts over instead of splicing when the archive was replaced", async () => {
		const source = stored();
		const disk = folder();
		source.drops.push({
			url: ARCHIVE,
			at: 50 * CHUNK,
			then: () => {
				source.files[ARCHIVE] = { bytes: replacement, etag: '"v2"' };
			},
		});
		expect((await settle(saveArchive(source, disk).saving)).error).toBeUndefined();
		expect(disk.files.get("gallery.zip")?.bytes).toEqual(replacement);
	});

	it.each([
		["another version", 206, { etag: '"v2"', "content-range": "bytes 500-999/1000" }],
		["no version", 206, { "content-range": "bytes 500-999/1000" }],
		["another position", 206, { etag: '"v1"', "content-range": "bytes 400-999/1000" }],
		["another size", 206, { etag: '"v1"', "content-range": "bytes 500-1199/1200" }],
		["an unsatisfiable range", 416, { "content-range": "bytes */100" }],
	])("never appends a partial response for %s", async (_name, status, headers) => {
		const source = stored();
		const disk = folder();
		source.drops.push({ url: ARCHIVE, at: 50 * CHUNK });
		// Exactly the missing length, so only the headers can reveal the mismatch.
		source.state.respond = () => new Response(replacement.slice(0, 50 * CHUNK), { status, headers });
		expect((await settle(saveArchive(source, disk).saving)).error).toBeUndefined();
		expect(disk.files.get("gallery.zip")?.bytes).toEqual(archive);
		expect(source.requests.at(-1)).toMatchObject({ range: null, status: 200 });
	});

	it.each([
		["its length is unknown", { "content-range": "bytes 500-999/*" }],
		["it stops before the end", { "content-range": "bytes 500-998/1000" }],
		["its length header disagrees", { "content-length": "400" }],
		["it is encoded", { "content-encoding": "gzip" }],
		["the version is weak", { etag: 'W/"v1"' }],
	])("starts over when a matching partial response is doubtful because %s", async (_name, doubt) => {
		const source = stored();
		const disk = folder();
		source.drops.push({ url: ARCHIVE, at: 50 * CHUNK });
		source.state.respond = () =>
			new Response(replacement.slice(0, 50 * CHUNK), {
				status: 206,
				headers: { etag: '"v1"', "content-range": "bytes 500-999/1000", ...doubt },
			});
		expect((await settle(saveArchive(source, disk).saving)).error).toBeUndefined();
		expect(await sha256(disk.files.get("gallery.zip")?.bytes)).toBe(await sha256(archive));
		expect(source.requests.at(-1)).toMatchObject({ range: null, status: 200 });
	});

	it("starts over from a complete response that still names the requested range", async () => {
		const source = stored();
		const disk = folder();
		source.drops.push({ url: ARCHIVE, at: 50 * CHUNK });
		source.state.respond = () =>
			new Response(archive.slice(), {
				headers: { etag: '"v1"', "content-range": "bytes 500-999/1000" },
			});
		expect((await settle(saveArchive(source, disk).saving)).error).toBeUndefined();
		expect(await sha256(disk.files.get("gallery.zip")?.bytes)).toBe(await sha256(archive));
		expect(source.requests.map(({ status }) => status)).toEqual([200, 200]);
	});

	it("starts over when a continued response sends more than the missing bytes", async () => {
		const source = stored();
		const disk = folder();
		source.drops.push({ url: ARCHIVE, at: 50 * CHUNK });
		source.state.respond = () =>
			new Response(archive.slice(49 * CHUNK), {
				status: 206,
				headers: { etag: '"v1"', "content-range": "bytes 500-999/1000" },
			});
		expect((await settle(saveArchive(source, disk).saving)).error).toBeUndefined();
		expect(await sha256(disk.files.get("gallery.zip")?.bytes)).toBe(await sha256(archive));
		expect(source.requests.at(-1)).toMatchObject({ range: null, status: 200 });
	});

	it.each<[string, Record<string, string>]>([
		["no version", {}],
		["a weak version", { etag: 'W/"v1"' }],
		["an encoded body", { etag: '"v1"', "content-encoding": "gzip" }],
		["no length", { etag: '"v1"', "content-length": "" }],
	])("starts over without asking for a range after a response with %s", async (_name, headers) => {
		const source = stored();
		const disk = folder();
		source.drops.push({ url: ARCHIVE, at: 50 * CHUNK });
		source.state.describe = (response) => {
			response.headers.delete("etag");
			for (const [name, value] of Object.entries(headers)) {
				if (value) response.headers.set(name, value);
				else response.headers.delete(name);
			}
		};
		expect((await settle(saveArchive(source, disk).saving)).error).toBeUndefined();
		expect(await sha256(disk.files.get("gallery.zip")?.bytes)).toBe(await sha256(archive));
		expect(source.requests.map(({ range }) => range)).toEqual([null, null]);
	});

	it("asks for the whole file again when nothing arrived before the drop", async () => {
		const source = stored();
		const disk = folder();
		source.drops.push({ url: ARCHIVE, at: 0 });
		expect((await settle(saveArchive(source, disk).saving)).error).toBeUndefined();
		expect(await sha256(disk.files.get("gallery.zip")?.bytes)).toBe(await sha256(archive));
		expect(source.requests.map(({ range }) => range)).toEqual([null, null]);
		expect(source.state.sentBytes).toBe(archive.byteLength);
	});

	it("stops starting over when a server without range support keeps dropping", async () => {
		const source = stored();
		const disk = folder();
		source.state.ignoreRange = true;
		for (let drop = 0; drop < 10; drop++) source.drops.push({ url: ARCHIVE, at: 50 * CHUNK });
		const { error } = await settle(saveArchive(source, disk).saving);
		expect(error).toEqual(new TypeError("network error"));
		expect(source.state.sentBytes).toBe(4 * 50 * CHUNK);
		expect(disk.names()).toEqual([]);
	});

	it("matches the source exactly after drops at 300 random sets of positions", async () => {
		const random = randomNumbers(809);
		for (let run = 0; run < 300; run++) {
			const size = 1 + random(400);
			const source = gallery({ [ARCHIVE]: { bytes: content(run, size), etag: `"${run}"` } });
			const disk = folder();
			const positions = Array.from({ length: 1 + random(5) }, () => random(size + 1));
			// Always include both ends of the file among the runs.
			if (run % 10 === 0) positions.push(0, size - 1);
			for (const at of positions.sort((a, b) => a - b)) {
				source.drops.push({ url: ARCHIVE, at, clean: at < size && random(4) === 0 });
			}
			const label = `size ${size}, drops at ${positions}`;
			expect((await settle(saveArchive(source, disk).saving)).error, label).toBeUndefined();
			expect(await sha256(disk.files.get("gallery.zip")?.bytes), label).toBe(await sha256(content(run, size)));
			expect(source.state.sentBytes, label).toBe(size);
		}
	});

	it("never mixes versions when files change and servers misbehave at random", async () => {
		const random = randomNumbers(1911);
		let saved = 0;
		for (let run = 0; run < 300; run++) {
			const size = 20 + random(200);
			const versions = [0, 1, 2].map((version) => ({
				// Equal sizes, so length alone cannot reveal a replaced file.
				bytes: content(run * 3 + version, size),
				etag: `"${run}-${version}"`,
			}));
			const source = gallery({ [ARCHIVE]: versions[0] });
			const disk = folder();
			for (let drop = 0; drop < 1 + random(3); drop++) {
				const version = versions[random(3)];
				source.drops.push({
					url: ARCHIVE,
					at: random(size),
					then: () => {
						source.files[ARCHIVE] = version;
					},
				});
			}
			source.state.respond = () => {
				const wrong = versions[random(3)];
				const start = random(size);
				const range = `bytes ${start}-${size - 1}/${size}`;
				switch (random(6)) {
					case 0:
						return new Response(wrong.bytes.slice(start), {
							status: 206,
							headers: { etag: wrong.etag, "content-range": range },
						});
					case 1:
						return new Response(wrong.bytes.slice(start), { status: 206, headers: { etag: wrong.etag } });
					case 2:
						return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
					case 3:
						return new Response(wrong.bytes.slice(), {
							headers: { etag: wrong.etag, "content-length": String(size) },
						});
					default:
						return null;
				}
			};
			const { error } = await settle(saveArchive(source, disk).saving);
			const file = disk.files.get("gallery.zip")?.bytes;
			if (error) {
				expect(file).toBeUndefined();
				continue;
			}
			saved += 1;
			const hashes = await Promise.all(versions.map(({ bytes }) => sha256(bytes)));
			expect(hashes).toContain(await sha256(file));
		}
		expect(saved).toBeGreaterThan(250);
	});

	it("never gives up while offline and continues as soon as the connection returns", async () => {
		const source = stored();
		const disk = folder();
		const { connections, saving, window } = saveArchive(source, disk);
		source.drops.push({
			url: ARCHIVE,
			at: 50 * CHUNK,
			then: () => {
				source.state.online = window.navigator.onLine = false;
			},
		});
		// Far longer than the attempts allowed while online.
		await vi.advanceTimersByTimeAsync(10 * 60_000);
		expect(new Set(connections)).toEqual(new Set(["offline"]));

		source.state.online = window.navigator.onLine = true;
		window.dispatchEvent(new Event("online"));
		await saving;
		expect(connections.at(-1)).toBe("connected");
		expect(await sha256(disk.files.get("gallery.zip")?.bytes)).toBe(await sha256(archive));
		expect(source.state.sentBytes).toBe(archive.byteLength);
	});

	it("allows every attempt again once the connection returns", async () => {
		const source = stored();
		const disk = folder();
		const { saving, window } = saveArchive(source, disk);
		const outcome = saving.catch((error: unknown) => error);
		source.drops.push({
			url: ARCHIVE,
			at: 50 * CHUNK,
			then: () => {
				source.state.online = window.navigator.onLine = false;
			},
		});
		await vi.advanceTimersByTimeAsync(10 * 60_000);
		source.fetch.mockClear();
		window.navigator.onLine = true;
		window.dispatchEvent(new Event("online"));
		await vi.advanceTimersByTimeAsync(60_000);
		expect(await outcome).toEqual(new TypeError("Failed to fetch"));
		expect(source.fetch).toHaveBeenCalledTimes(7);
	});

	it("continues promptly although the system wrongly reports being offline", async () => {
		const source = stored();
		const disk = folder();
		source.drops.push({ url: ARCHIVE, at: 50 * CHUNK });
		const { saving, window } = saveArchive(source, disk);
		window.navigator.onLine = false;
		await vi.advanceTimersByTimeAsync(500);
		await saving;
		expect(await sha256(disk.files.get("gallery.zip")?.bytes)).toBe(await sha256(archive));
	});

	it("reports each interruption once it starts and once it ends", async () => {
		const source = stored();
		const disk = folder();
		source.drops.push({ url: ARCHIVE, at: 50 * CHUNK });
		const { connections, saving } = saveArchive(source, disk);
		await settle(saving);
		expect(connections).toEqual(["reconnecting", "connected"]);
	});

	it("gives up after a bounded number of attempts and leaves no archive behind", async () => {
		const source = stored();
		const disk = folder();
		source.drops.push({
			url: ARCHIVE,
			at: 50 * CHUNK,
			then: () => {
				source.state.online = false;
			},
		});
		const { error } = await settle(saveArchive(source, disk).saving);
		expect(error).toEqual(new TypeError("Failed to fetch"));
		expect(source.fetch).toHaveBeenCalledTimes(7);
		expect(disk.names()).toEqual([]);
	});

	it("keeps the existing error when access ends before the archive can continue", async () => {
		const source = stored();
		const disk = folder();
		source.drops.push({ url: ARCHIVE, at: 50 * CHUNK });
		source.state.respond = () => new Response("Invalid or expired token", { status: 403 });
		const { error } = await settle(saveArchive(source, disk).saving);
		expect(error).toMatchObject({
			name: "PreparedZipDownloadError",
			message: "Prepared ZIP archive download failed.",
			status: 403,
		});
		expect(source.fetch).toHaveBeenCalledTimes(2);
	});

	it("rides out a temporary server error while continuing", async () => {
		const source = stored();
		const disk = folder();
		let failures = 2;
		source.drops.push({ url: ARCHIVE, at: 50 * CHUNK });
		source.state.respond = () => (failures-- > 0 ? new Response("", { status: 502 }) : null);
		expect((await settle(saveArchive(source, disk).saving)).error).toBeUndefined();
		expect(disk.files.get("gallery.zip")?.bytes).toEqual(archive);
		expect(source.state.sentBytes).toBe(archive.byteLength);
	});

	it.each([true, false])("cancels while waiting to reconnect (online: %s)", async (onLine) => {
		const source = stored();
		const disk = folder();
		const controller = new AbortController();
		const reason = new DOMException("Download canceled.", "AbortError");
		disk.hooks.abort = vi.fn();
		source.drops.push({
			url: ARCHIVE,
			at: 50 * CHUNK,
			then: () => {
				source.state.online = false;
				setTimeout(() => controller.abort(reason), 100);
			},
		});
		const { saving, window } = saveArchive(source, disk, { signal: controller.signal });
		window.navigator.onLine = onLine;
		const outcome = saving.catch((error: unknown) => error);
		await vi.advanceTimersByTimeAsync(100);
		expect(await outcome).toBe(reason);
		expect(source.fetch).toHaveBeenCalledTimes(1);
		expect(disk.hooks.abort).toHaveBeenCalledTimes(1);
	});

	it("does not retry a failed disk write", async () => {
		const source = stored();
		const disk = folder();
		const failure = new DOMException("Disk full", "QuotaExceededError");
		disk.hooks.write = vi.fn().mockRejectedValue(failure);
		const { error } = await settle(saveArchive(source, disk).saving);
		expect(error).toBe(failure);
		expect(source.fetch).toHaveBeenCalledTimes(1);
	});

	it("reports an interruption while saving a newly prepared archive", async () => {
		const source = stored();
		const disk = folder();
		const connections: Connection[] = [];
		source.drops.push({ url: `${ARCHIVE}?token=t`, at: 50 * CHUNK });
		source.files[`${ARCHIVE}?token=t`] = source.files[ARCHIVE];
		const window = Object.assign(browser(source), {
			showSaveFilePicker: async () => disk.fileHandle("gallery.zip"),
			setTimeout,
			clearTimeout,
		});
		window.fetch.mockImplementationOnce(async () =>
			Response.json({
				status: "ready",
				requestId: "request-1",
				imageCount: 1,
				totalBytes: 1,
				archiveBytes: 1,
				processedBytes: 1,
				archiveDownloadPath: "/archive.zip",
			}),
		);
		const saving = runPreparedZipDownload({
			document: {} as Document,
			galleryName: "gallery",
			onConnection: (connection) => connections.push(connection),
			plan: {
				type: "tooLarge",
				totalBytes: 1,
				maxBytes: 1,
				prepare: {
					action: "https://gallery.example/prepare",
					body: { token: "t", galleryName: "gallery", imageKeys: [] },
				},
			},
			saveToFile: true,
			token: "t",
			window: window as unknown as Window & typeof globalThis,
			workerUrl: "https://gallery.example",
		});
		expect((await settle(saving)).error).toBeUndefined();
		expect(connections).toEqual(["reconnecting", "connected"]);
		expect(await sha256(disk.files.get("gallery.zip")?.bytes)).toBe(await sha256(archive));
	});
});

describe("folder resume", () => {
	/** Ends the connection inside one photo and keeps it down until the save fails. */
	async function interrupt(source: Gallery, disk: Folder, images: GalleryDownloadImage[], at: number) {
		source.drops.push({
			url: `https://gallery.example/${at}`,
			at: 5 * CHUNK,
			then: () => {
				source.state.online = false;
			},
		});
		const { error } = await settle(saveFolder(source, disk, images).saving);
		expect(error).toEqual(new TypeError("Failed to fetch"));
		source.state.online = true;
		source.requests.length = 0;
	}

	const downloaded = (source: Gallery) =>
		source.requests.filter(({ method }) => method === "GET").map(({ url }) => url.split("/").at(-1));

	it("continues the interrupted photo without a second attempt", async () => {
		const { images, source } = photos(3);
		const disk = folder();
		source.drops.push({ url: images[1].downloadUrl, at: 5 * CHUNK });
		expect((await settle(saveFolder(source, disk, images).saving)).error).toBeUndefined();
		expect(disk.names()).toEqual(["photo-0.jpg", "photo-1.jpg", "photo-2.jpg"]);
		expect(disk.files.get("photo-1.jpg")?.bytes).toEqual(content(1));
		expect(source.state.sentBytes).toBe(3 * 10 * CHUNK);
	});

	it("does not overwrite a file that appeared while it waited for a connection", async () => {
		const { images, source } = photos(1);
		const disk = folder();
		const theirs = content(80);
		source.state.online = false;
		const { saving } = saveFolder(source, disk, images);
		await vi.advanceTimersByTimeAsync(100);
		disk.put("photo-0.jpg", theirs);
		source.state.online = true;
		expect((await settle(saving)).error).toBeUndefined();
		expect(disk.files.get("photo-0.jpg")?.bytes).toEqual(theirs);
		expect(disk.files.get("photo-0-2.jpg")?.bytes).toEqual(content(0));
	});

	it("asks for write access before the first photo can wait for a connection", async () => {
		const { images, source } = photos(1);
		const disk = folder();
		const steps: string[] = [];
		source.fetch.mockImplementationOnce(async () => {
			steps.push("request");
			throw new TypeError("Failed to fetch");
		});
		const window = Object.assign(browser(source), {
			showDirectoryPicker: async () =>
				Object.assign(disk.handle(), {
					requestPermission: async ({ mode }: { mode: string }) => {
						steps.push(mode);
						return "granted" as const;
					},
				}),
		}) as unknown as Window & typeof globalThis;
		expect((await settle(saveGalleryImagesToDirectory({ images, window }))).error).toBeUndefined();
		expect(steps).toEqual(["readwrite", "request"]);
		expect(disk.files.get("photo-0.jpg")?.bytes).toEqual(content(0));
	});

	it("downloads only what is missing when the same folder is chosen again", async () => {
		const { images, source } = photos(10);
		const disk = folder();
		await interrupt(source, disk, images, 8);
		// The last photo was already arriving, so it finished while the ninth kept trying.
		const names = images.map(({ filename }) => filename);
		expect(disk.names()).toEqual(names.filter((_, index) => index !== 8));

		const { progress, saving } = saveFolder(source, disk, images);
		expect((await settle(saving)).error).toBeUndefined();
		expect(downloaded(source)).toEqual(["8"]);
		expect(progress).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
		expect(disk.names().sort()).toEqual(names);
		for (const [index, { filename }] of images.entries()) {
			expect(disk.files.get(filename)?.bytes).toEqual(content(index));
		}
	});

	it("keeps distinct photos that share a filename", async () => {
		const { images, source } = photos(4, () => "photo.jpg");
		const disk = folder();
		await interrupt(source, disk, images, 2);
		expect((await settle(saveFolder(source, disk, images).saving)).error).toBeUndefined();
		expect(downloaded(source)).toEqual(["2", "3"]);
		expect([...disk.files].map(([name, { bytes }]) => [name, bytes])).toEqual([
			["photo.jpg", content(0)],
			["photo-2.jpg", content(1)],
			["photo-3.jpg", content(2)],
			["photo-4.jpg", content(3)],
		]);
	});

	it("downloads a photo again when the gallery now holds another version", async () => {
		const { images, source } = photos(3);
		const disk = folder();
		await interrupt(source, disk, images, 2);
		source.files[images[0].downloadUrl] = { bytes: content(50), etag: '"photo-0-edited"' };
		expect((await settle(saveFolder(source, disk, images).saving)).error).toBeUndefined();
		expect(downloaded(source)).toEqual(["0", "2"]);
		expect(disk.files.get("photo-0.jpg")?.bytes).toEqual(content(0));
		expect(disk.files.get("photo-0-2.jpg")?.bytes).toEqual(content(50));
	});

	it.each([
		["shortened", content(0, 4 * CHUNK)],
		["replaced by a file of the same size", content(60)],
	])("does not trust or overwrite a saved photo that was %s", async (_name, bytes) => {
		const { images, source } = photos(3);
		const disk = folder();
		await interrupt(source, disk, images, 2);
		disk.put("photo-0.jpg", bytes);
		expect((await settle(saveFolder(source, disk, images).saving)).error).toBeUndefined();
		expect(downloaded(source)).toEqual(["0", "2"]);
		expect(disk.files.get("photo-0.jpg")?.bytes).toEqual(bytes);
		expect(disk.files.get("photo-0-2.jpg")?.bytes).toEqual(content(0));
	});

	it("restores a saved photo that was deleted", async () => {
		const { images, source } = photos(3);
		const disk = folder();
		await interrupt(source, disk, images, 2);
		disk.files.delete("photo-1.jpg");
		expect((await settle(saveFolder(source, disk, images).saving)).error).toBeUndefined();
		expect(downloaded(source)).toEqual(["1", "2"]);
		expect(disk.files.get("photo-1.jpg")?.bytes).toEqual(content(1));
	});

	it("never adopts files it did not write, even with a matching name and size", async () => {
		const { images, source } = photos(2);
		const unrelated = content(70);
		const partial = content(1, 5 * CHUNK);
		const disk = folder({ "photo-0.jpg": unrelated, "photo-1.jpg": partial });
		expect((await settle(saveFolder(source, disk, images).saving)).error).toBeUndefined();
		expect([...disk.files].map(([name, { bytes }]) => [name, bytes])).toEqual([
			["photo-0.jpg", unrelated],
			["photo-1.jpg", partial],
			["photo-0-2.jpg", content(0)],
			["photo-1-2.jpg", content(1)],
		]);
	});

	it("saves everything when another folder is chosen", async () => {
		const { images, source } = photos(3);
		await interrupt(source, folder(), images, 2);
		const other = folder();
		expect((await settle(saveFolder(source, other, images).saving)).error).toBeUndefined();
		expect(downloaded(source)).toEqual(["0", "1", "2"]);
		expect(other.names()).toEqual(images.map(({ filename }) => filename));
	});

	it("does not remember photos without a strong version", async () => {
		const { images, source } = photos(2);
		const disk = folder();
		for (const { downloadUrl } of images) source.files[downloadUrl].etag = null;
		await settle(saveFolder(source, disk, images).saving);
		await settle(saveFolder(source, disk, images).saving);
		expect(source.requests.every(({ method }) => method === "GET")).toBe(true);
		expect(disk.names()).toHaveLength(4);
	});

	it.each(["cancel", "disk failure"])("removes the empty file after a %s", async (kind) => {
		const { images, source } = photos(2);
		const disk = folder();
		const controller = new AbortController();
		disk.hooks.write = async () => {
			if (kind === "cancel") controller.abort();
			else throw new DOMException("Disk full", "QuotaExceededError");
		};
		const { error } = await settle(saveFolder(source, disk, images, controller.signal).saving);
		expect(error).toMatchObject({ name: kind === "cancel" ? "AbortError" : "QuotaExceededError" });
		expect(disk.names()).toEqual([]);
		expect(source.fetch).toHaveBeenCalledTimes(1);
	});

	it("does not remove a file that gained content while its save failed", async () => {
		const { images, source } = photos(1);
		const disk = folder();
		const theirs = content(80);
		disk.hooks.write = async () => {
			disk.put("photo-0.jpg", theirs);
			throw new Error("write failed");
		};
		await settle(saveFolder(source, disk, images).saving);
		expect(disk.files.get("photo-0.jpg")?.bytes).toEqual(theirs);
	});
});
