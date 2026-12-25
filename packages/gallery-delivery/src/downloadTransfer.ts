import {
	abortReason,
	raceWithAbort,
	throwIfAborted,
	withGalleryWritable,
	type FileSystemWritableFileStreamLike,
} from "./downloadWritable";

/** Waits between reconnection attempts: about half a minute of outage before giving up. */
const RECONNECT_DELAYS_MS = [500, 1000, 2000, 4000, 8000, 16_000];

export type GalleryFileRequest = {
	window: Window & typeof globalThis;
	url: string;
	signal?: AbortSignal;
	cancellationMessage?: string;
};

/** Counts consecutive connection failures; only continued progress clears them. */
function reconnectBudget({ signal, cancellationMessage }: GalleryFileRequest) {
	let failures = 0;
	return {
		reset() {
			failures = 0;
		},
		async waitAfter(error: unknown) {
			throwIfAborted(signal, cancellationMessage);
			const delayMs = RECONNECT_DELAYS_MS[failures++];
			if (delayMs === undefined) throw error;
			let timer: ReturnType<typeof setTimeout> | undefined;
			await raceWithAbort(
				new Promise<void>((resolve) => {
					timer = setTimeout(resolve, delayMs);
				}),
				signal,
				() => clearTimeout(timer),
				cancellationMessage,
			);
		},
	};
}

function request(file: GalleryFileRequest, init?: RequestInit) {
	const { window, url, signal, cancellationMessage } = file;
	throwIfAborted(signal, cancellationMessage);
	return raceWithAbort(
		window.fetch(url, { ...init, signal }),
		signal,
		undefined,
		cancellationMessage,
	);
}

/** Retries only when no response arrived. HTTP failures are returned to the caller. */
export async function fetchGalleryFile(file: GalleryFileRequest, init?: RequestInit) {
	const budget = reconnectBudget(file);
	while (true) {
		try {
			return await request(file, init);
		} catch (error) {
			await budget.waitAfter(error);
		}
	}
}

/** The entity tag, when it identifies exact bytes. Weak tags cannot validate a byte range. */
export function strongEtag(response: Response) {
	const etag = response.headers.get("etag");
	return etag?.startsWith('"') ? etag : null;
}

function contentLength(response: Response) {
	const value = response.headers.get("content-length");
	const bytes = value ? Number(value) : Number.NaN;
	return Number.isSafeInteger(bytes) && bytes >= 0 ? bytes : undefined;
}

/** The full size when a response holds exactly the rest of the version already being saved. */
function continuedSize(response: Response, etag: string, offset: number, size?: number) {
	if (response.status !== 206 || strongEtag(response) !== etag) return null;
	const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get("content-range") ?? "");
	if (!range) return null;
	const [start, end, total] = range.slice(1).map(Number);
	const matches = start === offset && end === total - 1 && (size === undefined || size === total);
	return matches ? total : null;
}

/**
 * Yields a file's bytes in order, continuing after dropped connections. An
 * offset of zero after earlier bytes means the stored file changed: everything
 * yielded before it belongs to another version and must be discarded.
 */
async function* receiveGalleryFile(
	file: GalleryFileRequest,
	response: Response,
	failure: (response: Response) => Error,
) {
	const { signal, cancellationMessage } = file;
	const budget = reconnectBudget(file);
	let etag = strongEtag(response);
	let totalBytes = contentLength(response);
	let body = response.body;
	let offset = 0;
	let continued = false;

	while (true) {
		let dropped;
		const reader = body?.getReader();
		try {
			while (reader) {
				throwIfAborted(signal, cancellationMessage);
				const { value, done } = await raceWithAbort(
					reader.read(),
					signal,
					() => reader.cancel(abortReason(signal, cancellationMessage)),
					cancellationMessage,
				);
				if (done) break;
				throwIfAborted(signal, cancellationMessage);
				if (!value) continue;
				yield { offset, bytes: value, totalBytes, etag };
				offset += value.byteLength;
				if (continued) budget.reset();
			}
			// A strong tag means unencoded bytes, so a short body is an early end.
			if (!etag || totalBytes === undefined || offset >= totalBytes) return;
			dropped = new Error("Gallery download ended early.");
		} catch (error) {
			throwIfAborted(signal, cancellationMessage);
			if (!etag) throw error;
			dropped = error;
		} finally {
			reader?.releaseLock();
		}
		if (offset === totalBytes) return;

		while (true) {
			await budget.waitAfter(dropped);
			let next: Response;
			try {
				next = await request(
					file,
					offset > 0 ? { headers: { Range: `bytes=${offset}-`, "If-Range": etag } } : undefined,
				);
			} catch (error) {
				dropped = error;
				continue;
			}

			const size = continuedSize(next, etag, offset, totalBytes);
			continued = size !== null;
			if (size !== null) {
				totalBytes = size;
			} else if (next.status === 200) {
				etag = strongEtag(next);
				totalBytes = contentLength(next);
				if (offset > 0) yield { offset: 0, bytes: new Uint8Array(0), totalBytes, etag };
				offset = 0;
			} else {
				void next.body?.cancel().catch(() => {});
				dropped = failure(next);
				if (next.status === 206 || next.status === 416) {
					// Not the rest of this version. Ask for the whole file instead.
					yield { offset: 0, bytes: new Uint8Array(0), totalBytes, etag };
					offset = 0;
				} else if (next.status < 500) {
					throw dropped;
				}
				continue;
			}
			body = next.body;
			break;
		}
	}
}

/** Saves one file whole or not at all, and reports which version was saved. */
export async function saveGalleryFile({
	file,
	response,
	writable,
	failure,
	onProgress,
}: {
	file: GalleryFileRequest;
	response: Response;
	writable: FileSystemWritableFileStreamLike;
	failure: (response: Response) => Error;
	onProgress?: (savedBytes: number, totalBytes?: number) => void;
}) {
	let savedBytes = 0;
	let savedEtag = strongEtag(response);
	await withGalleryWritable(
		writable,
		file.signal,
		async ({ write, restart }) => {
			if (!response.body) {
				const blob = await response.blob();
				await write(blob);
				savedBytes = blob.size;
				onProgress?.(savedBytes, contentLength(response));
				return;
			}
			for await (const { offset, bytes, totalBytes, etag } of receiveGalleryFile(
				file,
				response,
				failure,
			)) {
				if (offset !== savedBytes) {
					await restart();
					savedBytes = 0;
				}
				savedEtag = etag;
				if (bytes.byteLength === 0) continue;
				await write(writableChunk(bytes));
				savedBytes += bytes.byteLength;
				onProgress?.(savedBytes, totalBytes);
			}
		},
		file.cancellationMessage,
	);
	return { etag: savedEtag, size: savedBytes };
}

export function writableChunk(chunk: Uint8Array) {
	return chunk.buffer instanceof ArrayBuffer &&
		chunk.byteOffset === 0 &&
		chunk.byteLength === chunk.buffer.byteLength
		? chunk.buffer
		: chunk.slice().buffer;
}
