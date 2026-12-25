import { describe, expect, it, vi } from "vitest";
import type { GalleryDownloadPlan } from "./downloadPlan";
import {
	cancelPreparedZipDownload,
	choosePreparedZipArchiveFile,
	PreparedZipDownloadError,
	prepareGalleryZipDownload,
	runPreparedZipDownload,
	savePreparedZipArchiveResponseToFile,
	savePreparedZipArchiveToFile,
	triggerPreparedZipArchiveDownload,
	waitForPreparedZipArchive,
} from "./preparedZip";

const plan: Extract<GalleryDownloadPlan, { type: "tooLarge" }> = {
	type: "tooLarge",
	totalBytes: 1300,
	maxBytes: 1024,
	prepare: {
		action: "https://gallery-worker.example.com/download/zip/prepare",
		body: {
			token: "token/with?chars",
			galleryName: "client gallery",
			imageKeys: [
				"angelsrest.online/gallery/original/dscf0001.jpg",
				"angelsrest.online/gallery/original/dscf0002.raf",
			],
		},
	},
};

function readyStatus() {
	return {
		status: "ready",
		requestId: "request-123",
		imageCount: 2,
		totalBytes: 1300,
		archiveBytes: 1400,
		processedBytes: 1300,
		archiveDownloadPath: "/download/zip/prepare/request-123/archive",
	};
}

function textFromWrites(writes: unknown[]) {
	return writes
		.map((write) => {
			if (write instanceof ArrayBuffer) return new TextDecoder().decode(write);
			if (write instanceof Uint8Array) return new TextDecoder().decode(write);
			if (write instanceof Blob) return "";
			return String(write);
		})
		.join("");
}

function createSaveFilePickerWindow(
	response = new Response("zip-bytes", {
		headers: { "content-length": "9" },
	}),
) {
	const writes: unknown[] = [];
	const writable = {
		write: vi.fn(async (chunk: unknown) => {
			writes.push(chunk);
		}),
		close: vi.fn(async () => {}),
		abort: vi.fn(async () => {}),
	};
	const file = {
		createWritable: vi.fn(async () => writable),
	};
	const showSaveFilePicker = vi.fn(async () => file);
	const win = {
		fetch: vi.fn(async () => response),
		showSaveFilePicker,
	} as unknown as Window & typeof globalThis;

	return { file, showSaveFilePicker, win, writable, writes };
}

function createDownloadDocument() {
	const anchor = {
		click: vi.fn(),
		remove: vi.fn(),
		href: "",
		download: "",
		rel: "",
	};
	const document = {
		body: { appendChild: vi.fn() },
		createElement: vi.fn(() => anchor),
	} as unknown as Document;

	return { anchor, document };
}

describe("prepared ZIP download client", () => {
	it("posts oversized download plans to the Worker prepare route", async () => {
		const fetch = vi.fn(async () =>
			Response.json({
				...readyStatus(),
				status: "queued",
				archiveDownloadPath: undefined,
			}),
		);

		const response = await prepareGalleryZipDownload({ fetch, plan });

		expect(response).toMatchObject({ status: "queued", requestId: "request-123" });
		expect(fetch).toHaveBeenCalledWith(plan.prepare.action, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(plan.prepare.body),
			signal: undefined,
		});
	});

	it("posts cancellation to the prepared ZIP Worker cancel route", async () => {
		const fetch = vi.fn(async () =>
			Response.json({
				...readyStatus(),
				status: "canceled",
				archiveDownloadPath: undefined,
			}),
		);

		const response = await cancelPreparedZipDownload({
			fetch,
			requestId: "request/with spaces",
			token: "token/with?chars",
			workerUrl: "https://gallery-worker.example.com/",
		});

		expect(response).toMatchObject({ status: "canceled", requestId: "request-123" });
		expect(fetch).toHaveBeenCalledWith(
			"https://gallery-worker.example.com/download/zip/prepare/request%2Fwith%20spaces/cancel?token=token%2Fwith%3Fchars",
			{ method: "POST", signal: undefined },
		);
	});

	it("polls until the prepared ZIP archive is ready", async () => {
		const fetch = vi.fn(async () => Response.json(readyStatus()));
		const scheduled: Array<() => void> = [];
		const statuses: string[] = [];
		const promise = waitForPreparedZipArchive({
			clearTimeout: vi.fn(),
			fetch,
			initialStatus: {
				...readyStatus(),
				status: "building",
				archiveDownloadPath: undefined,
			},
			onStatus(status) {
				statuses.push(status.status);
			},
			pollIntervalMs: 25,
			setTimeout(callback) {
				scheduled.push(callback);
				return scheduled.length as unknown as ReturnType<typeof globalThis.setTimeout>;
			},
			token: "token/with?chars",
			workerUrl: "https://gallery-worker.example.com/",
		});

		expect(scheduled).toHaveLength(1);
		scheduled[0]();
		await expect(promise).resolves.toBe(
			"https://gallery-worker.example.com/download/zip/prepare/request-123/archive?token=token%2Fwith%3Fchars",
		);
		expect(statuses).toEqual(["building", "ready"]);
		expect(fetch).toHaveBeenCalledWith(
			"https://gallery-worker.example.com/download/zip/prepare/request-123?token=token%2Fwith%3Fchars",
			{ signal: undefined },
		);
	});

	describe("when a status check fails while the archive is being built", () => {
		const dropped = () => Promise.reject(new TypeError("Failed to fetch"));
		const answer = (status: number) => () =>
			Promise.resolve(Response.json({ error: "temporary" }, { status }));
		const ready = () => Promise.resolve(Response.json(readyStatus()));

		function wait(answers: Array<() => Promise<Response>>, isOffline?: () => boolean) {
			const delays: number[] = [];
			const controller = new AbortController();
			const fetch = vi.fn(async () => (answers.shift() ?? dropped)());
			const promise = waitForPreparedZipArchive({
				clearTimeout: vi.fn(),
				fetch,
				initialStatus: { ...readyStatus(), status: "building", archiveDownloadPath: undefined },
				isOffline,
				pollIntervalMs: 25,
				setTimeout(callback, delay) {
					delays.push(delay);
					// An hour offline is long enough to show that waiting has no limit.
					if (delays.length < 230) queueMicrotask(callback);
					else queueMicrotask(() => controller.abort(new DOMException("Canceled.", "AbortError")));
					return 0 as unknown as ReturnType<typeof globalThis.setTimeout>;
				},
				signal: controller.signal,
				token: "token",
				workerUrl: "https://gallery-worker.example.com",
			});
			return { promise, fetch, delays };
		}

		it.each([
			["a dropped connection", [dropped]],
			["a server error", [answer(503)]],
			["a rate limit", [answer(429)]],
			["several failures in a row", [dropped, answer(502), dropped, answer(503), dropped]],
		])("keeps waiting for the archive after %s", async (_name, failures) => {
			const { promise, fetch } = wait([...failures, ready]);
			await expect(promise).resolves.toContain("/download/zip/prepare/request-123/archive");
			expect(fetch).toHaveBeenCalledTimes(failures.length + 1);
		});

		it("starts counting again after a check succeeds", async () => {
			const building = () =>
				Promise.resolve(
					Response.json({ ...readyStatus(), status: "building", archiveDownloadPath: undefined }),
				);
			const four = [dropped, dropped, dropped, dropped];
			const { promise } = wait([...four, building, ...four, building, ...four, ready]);
			await expect(promise).resolves.toContain("/archive");
		});

		it("gives up after about half a minute online", async () => {
			const { promise, delays } = wait([]);
			await expect(promise).rejects.toThrow("Failed to fetch");
			expect(delays).toEqual([25, 2000, 2000, 4000, 8000, 16_000]);
		});

		it("waits as long as the browser is offline, and can still be canceled", async () => {
			const { promise, delays } = wait([], () => true);
			await expect(promise).rejects.toMatchObject({ name: "AbortError" });
			expect(delays).toHaveLength(230);
			expect(Math.max(...delays)).toBe(16_000);
		});

		it("has all its tries again once the connection is back", async () => {
			let checks = 0;
			const offlineChecks = 10;
			const failing = () => {
				checks++;
				return dropped();
			};
			const answers = [...Array(offlineChecks + 5).fill(failing), ready];
			const { promise, delays } = wait(answers, () => checks <= offlineChecks);
			await expect(promise).resolves.toContain("/archive");
			expect(delays.slice(-5)).toEqual([2000, 2000, 4000, 8000, 16_000]);
		});

		it.each([401, 403, 404, 410])("stops at once when the server answers %d", async (status) => {
			const { promise, fetch } = wait([answer(status), ready]);
			await expect(promise).rejects.toMatchObject({ name: "PreparedZipDownloadError", status });
			expect(fetch).toHaveBeenCalledOnce();
		});
	});

	it("throws when the prepared ZIP build fails", async () => {
		await expect(
			waitForPreparedZipArchive({
				clearTimeout: vi.fn(),
				fetch: vi.fn(),
				initialStatus: {
					...readyStatus(),
					status: "failed",
					error: "source changed",
					archiveDownloadPath: undefined,
				},
				setTimeout: vi.fn(),
				token: "token",
				workerUrl: "https://gallery-worker.example.com",
			}),
		).rejects.toThrow(new PreparedZipDownloadError("source changed"));
	});

	it("treats canceled prepared ZIP status as user cancellation", async () => {
		await expect(
			waitForPreparedZipArchive({
				clearTimeout: vi.fn(),
				fetch: vi.fn(),
				initialStatus: {
					...readyStatus(),
					status: "canceled",
					archiveDownloadPath: undefined,
				},
				setTimeout: vi.fn(),
				token: "token",
				workerUrl: "https://gallery-worker.example.com",
			}),
		).rejects.toMatchObject({ name: "AbortError" });
	});

	it("aborts while waiting for the next prepared ZIP status poll", async () => {
		const controller = new AbortController();
		const clearTimeout = vi.fn();
		const fetch = vi.fn();
		const scheduled: Array<() => void> = [];
		const promise = waitForPreparedZipArchive({
			clearTimeout,
			fetch,
			initialStatus: {
				...readyStatus(),
				status: "building",
				archiveDownloadPath: undefined,
			},
			pollIntervalMs: 25,
			setTimeout(callback) {
				scheduled.push(callback);
				return 123 as unknown as ReturnType<typeof globalThis.setTimeout>;
			},
			signal: controller.signal,
			token: "token",
			workerUrl: "https://gallery-worker.example.com",
		});

		controller.abort(new DOMException("Download canceled.", "AbortError"));

		await expect(promise).rejects.toMatchObject({ name: "AbortError" });
		expect(clearTimeout).toHaveBeenCalledWith(123);
		expect(fetch).not.toHaveBeenCalled();
	});

	it("passes abort signals into in-flight prepared ZIP status fetches", async () => {
		const controller = new AbortController();
		const abortError = new DOMException("Download canceled.", "AbortError");
		const fetch = vi.fn(
			() =>
				new Promise<Response>((_, reject) => {
					controller.signal.addEventListener("abort", () => reject(controller.signal.reason), {
						once: true,
					});
				}),
		);
		const scheduled: Array<() => void> = [];
		const promise = waitForPreparedZipArchive({
			clearTimeout: vi.fn(),
			fetch,
			initialStatus: {
				...readyStatus(),
				status: "building",
				archiveDownloadPath: undefined,
			},
			pollIntervalMs: 25,
			setTimeout(callback) {
				scheduled.push(callback);
				return scheduled.length as unknown as ReturnType<typeof globalThis.setTimeout>;
			},
			signal: controller.signal,
			token: "token",
			workerUrl: "https://gallery-worker.example.com",
		});

		scheduled[0]();
		await Promise.resolve();
		expect(fetch).toHaveBeenCalledWith(
			"https://gallery-worker.example.com/download/zip/prepare/request-123?token=token",
			{ signal: controller.signal },
		);
		controller.abort(abortError);

		await expect(promise).rejects.toBe(abortError);
	});

	it("triggers a browser download for ready prepared ZIP archives", () => {
		const anchor = {
			click: vi.fn(),
			remove: vi.fn(),
			href: "",
			download: "",
			rel: "",
		};
		const document = {
			body: { appendChild: vi.fn() },
			createElement: vi.fn(() => anchor),
		} as unknown as Document;

		triggerPreparedZipArchiveDownload({
			document,
			filename: "client gallery.zip",
			url: "https://gallery-worker.example.com/download/zip/prepare/request-123/archive?token=t",
		});

		expect(anchor).toMatchObject({
			href: "https://gallery-worker.example.com/download/zip/prepare/request-123/archive?token=t",
			download: "client gallery.zip",
			rel: "noopener",
		});
		expect(document.body.appendChild).toHaveBeenCalledWith(anchor);
		expect(anchor.click).toHaveBeenCalled();
		expect(anchor.remove).toHaveBeenCalled();
	});

	it("streams a ready prepared ZIP archive into a user-chosen file", async () => {
		const { showSaveFilePicker, win, writable, writes } = createSaveFilePickerWindow();
		const progress: Array<{ savedBytes: number; totalBytes?: number; filename: string }> = [];

		const archiveFile = await choosePreparedZipArchiveFile({
			filename: "client/gallery",
			window: win,
		});
		await savePreparedZipArchiveResponseToFile({
			archiveFile,
			onProgress: (next) => progress.push(next),
			url: "https://gallery-worker.example.com/download/zip/prepare/request-123/archive?token=t",
			window: win,
		});

		expect(showSaveFilePicker).toHaveBeenCalledWith({
			suggestedName: "client_gallery.zip",
			types: [{ description: "ZIP archive", accept: { "application/zip": [".zip"] } }],
		});
		expect(win.fetch).toHaveBeenCalledWith(
			"https://gallery-worker.example.com/download/zip/prepare/request-123/archive?token=t",
			{ signal: undefined },
		);
		expect(textFromWrites(writes)).toBe("zip-bytes");
		expect(writable.close).toHaveBeenCalledTimes(1);
		expect(writable.abort).not.toHaveBeenCalled();
		expect(progress.at(-1)).toEqual({
			savedBytes: 9,
			totalBytes: 9,
			filename: "client_gallery.zip",
		});
	});

	it("keeps the direct prepared ZIP save wrapper for simple callers", async () => {
		const { win, writable, writes } = createSaveFilePickerWindow();

		await savePreparedZipArchiveToFile({
			filename: "client.zip",
			url: "https://gallery-worker.example.com/archive.zip",
			window: win,
		});

		expect(textFromWrites(writes)).toBe("zip-bytes");
		expect(writable.close).toHaveBeenCalledTimes(1);
	});

	it("aborts the chosen file when prepared ZIP saving is canceled mid-write", async () => {
		const controller = new AbortController();
		const abortError = new DOMException("Download canceled.", "AbortError");
		const { win, writable } = createSaveFilePickerWindow();
		const archiveFile = await choosePreparedZipArchiveFile({
			filename: "client.zip",
			window: win,
		});
		writable.write.mockImplementationOnce(async () => {
			controller.abort(abortError);
			await Promise.resolve();
		});

		await expect(
			savePreparedZipArchiveResponseToFile({
				archiveFile,
				signal: controller.signal,
				url: "https://gallery-worker.example.com/archive.zip",
				window: win,
			}),
		).rejects.toBe(abortError);

		expect(writable.abort).toHaveBeenCalledWith(abortError);
		expect(writable.close).not.toHaveBeenCalled();
	});

	it("chooses a prepared ZIP destination before starting Worker prepare", async () => {
		const events: string[] = [];
		const { document } = createDownloadDocument();
		const { showSaveFilePicker, win, writable, writes } = createSaveFilePickerWindow();
		win.fetch = vi.fn(async (input: RequestInfo | URL) => {
			events.push(`fetch:${String(input)}`);
			if (String(input) === plan.prepare.action) return Response.json(readyStatus());
			return new Response("zip-bytes", { headers: { "content-length": "9" } });
		}) as typeof fetch;
		(showSaveFilePicker as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			events.push("picker");
			return { createWritable: vi.fn(async () => writable) };
		});

		const result = await runPreparedZipDownload({
			document,
			galleryName: "client gallery",
			onController: () => events.push("controller"),
			onRequestId: (requestId) => events.push(`request:${requestId}`),
			onStep: (step) => events.push(`step:${step}`),
			plan,
			saveToFile: true,
			token: "token/with?chars",
			window: win,
			workerUrl: "https://gallery-worker.example.com/",
		});

		expect(result).toMatchObject({ mode: "file", requestId: "request-123" });
		expect(events.slice(0, 4)).toEqual([
			"controller",
			"step:chooseArchiveFile",
			"picker",
			"step:preparing",
		]);
		expect(events.indexOf("picker")).toBeLessThan(events.indexOf(`fetch:${plan.prepare.action}`));
		expect(textFromWrites(writes)).toBe("zip-bytes");
	});

	it("exposes local abort while prepared ZIP prepare is in flight", async () => {
		const { document } = createDownloadDocument();
		const abortError = new DOMException("Download canceled.", "AbortError");
		const controllers: AbortController[] = [];
		const fetch = vi.fn(
			(_input: RequestInfo | URL, init?: RequestInit) =>
				new Promise<Response>((_, reject) => {
					init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), {
						once: true,
					});
				}),
		);
		const win = {
			clearTimeout: vi.fn(),
			fetch,
			setTimeout: vi.fn(),
		} as unknown as Window & typeof globalThis;

		const promise = runPreparedZipDownload({
			document,
			galleryName: "client gallery",
			onController: (controller) => controllers.push(controller),
			plan,
			saveToFile: false,
			token: "token/with?chars",
			window: win,
			workerUrl: "https://gallery-worker.example.com/",
		});

		expect(controllers).toHaveLength(1);
		expect(fetch).toHaveBeenCalledWith(plan.prepare.action, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(plan.prepare.body),
			signal: controllers[0].signal,
		});

		controllers[0].abort(abortError);
		await expect(promise).rejects.toBe(abortError);
	});
});
