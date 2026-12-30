import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type GalleryConnection, saveGalleryImagesToDirectory } from "./downloadDestination";
import type { GalleryDownloadImage } from "./downloadPlan";

type Transfer = {
	answer: (status?: number) => void;
	/** Sends the whole photo and ends it. */
	finish: () => void;
	/** Breaks the connection after some bytes. */
	drop: () => void;
	range: string | null;
	signal?: AbortSignal | null;
};

const bytesOf = (index: number) => new TextEncoder().encode(`photo ${index} `.repeat(4));

/** A gallery whose every answer the test decides, and a folder like a browser's. */
function setup(
	count: number,
	filename = (index: number) => `photo-${index}.jpg`,
	onDisk = (name: string) => name,
) {
	const files = new Map<string, Uint8Array>();
	const transfers = new Map<number, Transfer[]>();
	const requested: number[] = [];
	const open = new Set<string>();
	const hooks = { close: async (_name: string) => {} };
	const directory = {
		async getFileHandle(requestedName: string, options?: { create?: boolean }) {
			const name = onDisk(requestedName);
			if (!files.has(name)) {
				if (!options?.create) throw new DOMException("Missing", "NotFoundError");
				files.set(name, new Uint8Array(0));
			}
			return {
				async getFile() {
					return { size: files.get(name)?.byteLength ?? 0, lastModified: 1 };
				},
				async createWritable() {
					let pending: number[] = [];
					open.add(name);
					return {
						async write(data: ArrayBuffer) {
							pending.push(...new Uint8Array(data));
						},
						async truncate() {
							pending = [];
						},
						async close() {
							await hooks.close(name);
							files.set(name, Uint8Array.from(pending));
							open.delete(name);
						},
						async abort() {
							open.delete(name);
						},
					};
				},
			};
		},
		async removeEntry(name: string) {
			files.delete(name);
		},
	};
	const fetch = vi.fn((url: string, init?: RequestInit) => {
		const index = Number(url);
		const bytes = bytesOf(index);
		const range = new Headers(init?.headers).get("range");
		const offset = Number(/^bytes=(\d+)-$/.exec(range ?? "")?.[1] ?? 0);
		requested.push(index);
		return new Promise<Response>((resolve, reject) => {
			init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
			let body!: ReadableStreamDefaultController<Uint8Array>;
			const stream = new ReadableStream<Uint8Array>({
				start(controller) {
					body = controller;
				},
			});
			const headers = new Headers({
				etag: `"${index}"`,
				"content-length": String(bytes.byteLength - offset),
			});
			if (offset) {
				headers.set("content-range", `bytes ${offset}-${bytes.byteLength - 1}/${bytes.byteLength}`);
			}
			let answered = false;
			const answer = (status = offset ? 206 : 200) => {
				if (answered) return;
				answered = true;
				resolve(new Response(status < 300 ? stream : "no", { status, headers }));
			};
			const attempts = transfers.get(index) ?? [];
			transfers.set(index, attempts);
			attempts.push({
				answer,
				range,
				signal: init?.signal,
				finish() {
					answer();
					body.enqueue(bytes.slice(offset));
					body.close();
				},
				drop() {
					answer();
					body.enqueue(bytes.slice(0, 5));
					// The bytes sent so far must be read before the connection breaks.
					setTimeout(() => body.error(new TypeError("network error")), 1);
				},
			});
		});
	});
	const images = Array.from(
		{ length: count },
		(_, index): GalleryDownloadImage => ({
			downloadUrl: String(index),
			filename: filename(index),
			r2Key: `key-${index}`,
			sizeBytes: 1,
		}),
	);
	const progress: Array<[number, string]> = [];
	const connections: GalleryConnection[] = [];
	const controller = new AbortController();
	const window = Object.assign(new EventTarget(), {
		fetch,
		navigator: { onLine: true },
		showDirectoryPicker: async () => directory,
	});
	const outcome = saveGalleryImagesToDirectory({
		images,
		window: window as unknown as Window & typeof globalThis,
		onConnection: (connection) => connections.push(connection),
		onProgress: ({ completed, filename }) => progress.push([completed, filename]),
		signal: controller.signal,
	}).then(
		() => "saved",
		(error: unknown) => error,
	);
	const transfer = (index: number) => {
		const latest = transfers.get(index)?.at(-1);
		if (!latest) throw new Error(`Photo ${index} was not requested`);
		return latest;
	};
	/** Finishes photos until four are being downloaded at once. */
	const fillUp = async () => {
		for (const index of [0, 1, 2]) {
			await tick();
			transfer(index).finish();
		}
		await tick();
	};
	const contents = () =>
		Object.fromEntries([...files].map(([name, bytes]) => [name, new TextDecoder().decode(bytes)]));
	const textOf = (index: number) => new TextDecoder().decode(bytesOf(index));
	const put = (name: string, text: string) => files.set(name, new TextEncoder().encode(text));
	return {
		connections, contents, controller, fillUp, hooks, open, outcome, progress, put, requested, textOf, transfer,
	};
}

/** Lets everything that is not waiting for the test run. */
const tick = (ms = 5) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
	vi.useRealTimers();
});

describe("saving several photos at once", () => {
	it("downloads the first photo alone, then never more than four", async () => {
		const { fillUp, outcome, requested, transfer } = setup(9);
		await tick();
		expect(requested).toEqual([0]);
		await fillUp();
		expect(requested).toEqual([0, 1, 2, 3, 4, 5, 6]);
		transfer(5).finish();
		await tick();
		expect(requested).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
		for (const index of [3, 4, 6, 7, 8]) {
			transfer(index).finish();
			await tick();
		}
		expect(await outcome).toBe("saved");
	});

	it("names duplicates in gallery order even when they are answered in reverse", async () => {
		const { contents, fillUp, outcome, textOf, transfer } = setup(7, () => "photo.jpg");
		await fillUp();
		for (const index of [6, 5, 4, 3]) {
			transfer(index).finish();
			await tick();
			// Saved without waiting for the earlier photos, which are not even answered yet.
			expect(contents()[`photo-${index + 1}.jpg`]).toBe(textOf(index));
		}
		expect(await outcome).toBe("saved");
		expect(contents()).toEqual({
			"photo.jpg": textOf(0),
			"photo-2.jpg": textOf(1),
			"photo-3.jpg": textOf(2),
			"photo-4.jpg": textOf(3),
			"photo-5.jpg": textOf(4),
			"photo-6.jpg": textOf(5),
			"photo-7.jpg": textOf(6),
		});
	});

	it("never overwrites a file that took a name while the photos were downloading", async () => {
		const { contents, fillUp, outcome, put, textOf, transfer } = setup(7, () => "photo.jpg");
		await fillUp();
		put("photo-5.jpg", "theirs");
		for (const index of [3, 4, 5, 6]) transfer(index).finish();
		expect(await outcome).toBe("saved");
		expect(contents()).toEqual({
			"photo.jpg": textOf(0),
			"photo-2.jpg": textOf(1),
			"photo-3.jpg": textOf(2),
			"photo-4.jpg": textOf(3),
			"photo-5.jpg": "theirs",
			"photo-6.jpg": textOf(5),
			"photo-7.jpg": textOf(6),
			"photo-8.jpg": textOf(4),
		});
	});

	it("keeps apart names that only the disk considers equal", async () => {
		// macOS stores both spellings of é as one name.
		const { contents, fillUp, outcome, textOf, transfer } = setup(
			5,
			(index) => ["a.jpg", "b.jpg", "c.jpg", "\u00e9.jpg", "e\u0301.jpg"][index],
			(name) => name.normalize("NFC"),
		);
		await fillUp();
		transfer(4).finish();
		transfer(3).finish();
		expect(await outcome).toBe("saved");
		expect(Object.values(contents()).sort()).toEqual([0, 1, 2, 3, 4].map(textOf));
	});

	it("counts photos as they finish, whatever their order", async () => {
		const { fillUp, outcome, progress, transfer } = setup(7);
		await fillUp();
		for (const index of [3, 4, 5, 6]) transfer(index).answer();
		for (const index of [5, 3, 6, 4]) {
			transfer(index).finish();
			await tick();
		}
		await outcome;
		expect(progress).toEqual([
			[0, "photo-0.jpg"],
			[1, "photo-0.jpg"],
			[2, "photo-1.jpg"],
			[3, "photo-2.jpg"],
			[4, "photo-5.jpg"],
			[5, "photo-3.jpg"],
			[6, "photo-6.jpg"],
			[7, "photo-4.jpg"],
		]);
	});

	it("cancels every photo in progress at once and leaves only finished files", async () => {
		const { contents, controller, fillUp, open, outcome, progress, requested, textOf, transfer } = setup(12);
		await fillUp();
		transfer(3).answer();
		transfer(4).answer();
		await tick();
		expect(open.size).toBe(2);
		const reason = new DOMException("Download canceled.", "AbortError");
		controller.abort(reason);
		expect(await outcome).toBe(reason);
		for (const index of [3, 4, 5, 6]) expect(transfer(index).signal?.reason).toBe(reason);
		expect(open.size).toBe(0);
		expect(contents()).toEqual({
			"photo-0.jpg": textOf(0),
			"photo-1.jpg": textOf(1),
			"photo-2.jpg": textOf(2),
		});
		await tick(60_000);
		expect(requested).toHaveLength(7);
		expect(progress.at(-1)).toEqual([3, "photo-2.jpg"]);
	});

	it("lets earlier photos finish when one fails, and stops the later ones at once", async () => {
		const { contents, fillUp, open, outcome, requested, textOf, transfer } = setup(12);
		await fillUp();
		transfer(3).answer();
		transfer(5).answer();
		transfer(6).answer();
		transfer(4).answer(404);
		await tick();
		expect(transfer(3).signal?.aborted).toBe(false);
		expect(transfer(5).signal?.aborted).toBe(true);
		expect(transfer(6).signal?.aborted).toBe(true);
		transfer(3).finish();
		expect(await outcome).toEqual(new Error("Failed to download photo-4.jpg."));
		expect(requested).toHaveLength(7);
		expect(open.size).toBe(0);
		// The same files as when saving one by one.
		expect(contents()).toEqual({
			"photo-0.jpg": textOf(0),
			"photo-1.jpg": textOf(1),
			"photo-2.jpg": textOf(2),
			"photo-3.jpg": textOf(3),
		});
	});

	it("reports the first failing photo in gallery order when several fail", async () => {
		const { fillUp, outcome, transfer } = setup(12);
		await fillUp();
		transfer(5).answer(404);
		await tick();
		transfer(3).answer(404);
		expect(await outcome).toEqual(new Error("Failed to download photo-3.jpg."));
	});

	it.each([403, 408, 429, 500, 503])("asks again after one %s instead of stopping the whole save", async (status) => {
		const { contents, fillUp, outcome, requested, textOf, transfer } = setup(6);
		await fillUp();
		transfer(3).answer(status);
		for (const index of [4, 5]) transfer(index).finish();
		await tick(400);
		expect(requested).toHaveLength(6);
		await tick(200);
		expect(requested).toEqual([0, 1, 2, 3, 4, 5, 3]);
		transfer(3).finish();
		expect(await outcome).toBe("saved");
		expect(contents()["photo-3.jpg"]).toBe(textOf(3));
	});

	it.each([[403, 3], [503, 7], [404, 1]])(
		"stops after a lasting %s, having asked %i times",
		async (status, times) => {
			const { contents, outcome, requested, transfer } = setup(5);
			for (let time = 0; time < times; time++) {
				await tick();
				transfer(0).answer(status);
				await tick(16_000);
			}
			expect(await outcome).toEqual(new Error("Failed to download photo-0.jpg."));
			await tick(60_000);
			expect(requested).toHaveLength(times);
			expect(contents()).toEqual({});
		},
	);

	it("cancels while an earlier photo finishes after a failure", async () => {
		const { controller, fillUp, open, outcome, transfer } = setup(12);
		await fillUp();
		transfer(3).answer();
		transfer(4).answer(500);
		await tick();
		const reason = new DOMException("Download canceled.", "AbortError");
		controller.abort(reason);
		expect(await outcome).toBe(reason);
		expect(open.size).toBe(0);
	});

	it("stops every photo when the disk is full and leaves no empty files", async () => {
		const { contents, fillUp, hooks, open, outcome, requested, transfer } = setup(12);
		await fillUp();
		const full = new DOMException("Disk full", "QuotaExceededError");
		hooks.close = async () => {
			throw full;
		};
		for (const index of [6, 5, 4, 3]) transfer(index).finish();
		expect(await outcome).toBe(full);
		expect(open.size).toBe(0);
		expect(Object.keys(contents())).toEqual(["photo-0.jpg", "photo-1.jpg", "photo-2.jpg"]);
		expect(requested).toHaveLength(7);
	});

	it("resumes every interrupted photo from its own position", async () => {
		const { connections, contents, fillUp, outcome, textOf, transfer } = setup(7);
		await fillUp();
		for (const index of [3, 4, 5, 6]) transfer(index).drop();
		await tick(600);
		for (const index of [3, 4, 5, 6]) {
			expect(transfer(index).range).toBe("bytes=5-");
			transfer(index).finish();
		}
		expect(await outcome).toBe("saved");
		for (const index of [3, 4, 5, 6]) expect(contents()[`photo-${index}.jpg`]).toBe(textOf(index));
		expect(connections.at(0)).toBe("reconnecting");
		expect(connections.at(-1)).toBe("connected");
	});

	it("says the connection is lost only when no photo is arriving", async () => {
		const { connections, fillUp, outcome, transfer } = setup(7);
		await fillUp();
		for (const index of [4, 5, 6]) transfer(index).answer();
		transfer(3).drop();
		await tick(600);
		expect(connections).toEqual([]);
		for (const index of [4, 5, 6]) transfer(index).drop();
		await tick(100);
		expect(new Set(connections)).toEqual(new Set(["reconnecting"]));
		transfer(3).answer();
		await tick();
		expect(connections.at(-1)).toBe("connected");
		await tick(1000);
		for (const index of [3, 4, 5, 6]) transfer(index).finish();
		expect(await outcome).toBe("saved");
		expect(connections.filter((connection) => connection === "connected")).toHaveLength(1);
	});
});
