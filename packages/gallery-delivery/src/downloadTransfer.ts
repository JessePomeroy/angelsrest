import {
	abortReason,
	raceWithAbort,
	throwIfAborted,
	withGalleryWritable,
	type FileSystemWritableFileStreamLike,
} from "./downloadWritable";

/** Waits between reconnection attempts: about half a minute online before giving up. */
const RECONNECT_DELAYS_MS = [500, 1000, 2000, 4000, 8000, 16_000];
/** How often one file may discard received bytes and start over. */
const MAX_RESTARTS = 3;

/** Whether a transfer is receiving, retrying, or waiting for the browser to be online again. */
export type GalleryConnection = "connected" | "reconnecting" | "offline";

export type GalleryFileRequest = {
	window: Window & typeof globalThis;
	url: string;
	signal?: AbortSignal;
	cancellationMessage?: string;
	onConnection?: (connection: GalleryConnection) => void;
};

/** Paces reconnection. Only continued progress or a returning connection clears earlier failures. */
function reconnection(file: GalleryFileRequest) {
	const { window, signal, cancellationMessage, onConnection } = file;
	let failures = 0;
	let lost = false;
	return {
		progressed() {
			failures = 0;
		},
		restored() {
			if (lost) onConnection?.("connected");
			lost = false;
		},
		/**
		 * Waits before the next attempt, or throws the error once the attempts are spent.
		 * While offline it never gives up. It still tries, because some systems report
		 * being offline although they are connected.
		 */
		async waitAfter(error: unknown) {
			throwIfAborted(signal, cancellationMessage);
			const offline = !window.navigator.onLine;
			const delayMs =
				RECONNECT_DELAYS_MS[failures++] ?? (offline ? RECONNECT_DELAYS_MS.at(-1) : undefined);
			if (delayMs === undefined) throw error;
			lost = true;
			onConnection?.(offline ? "offline" : "reconnecting");

			let stopWaiting = () => {};
			const wait = new Promise<void>((resolve) => {
				const timer = setTimeout(resolve, delayMs);
				const online = () => {
					failures = 0;
					resolve();
				};
				window.addEventListener("online", online);
				stopWaiting = () => {
					clearTimeout(timer);
					window.removeEventListener("online", online);
				};
			});
			try {
				await raceWithAbort(wait, signal, undefined, cancellationMessage);
			} finally {
				stopWaiting();
			}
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

/** The gallery Worker also refuses when it could not check access in time, so ask again before believing it. */
const REFUSALS_TO_RETRY = 2;

/**
 * Retries when no response arrived. HTTP failures are returned to the caller, unless `failure`
 * names the error: then those that can pass by themselves are retried first.
 */
export async function fetchGalleryFile(
	file: GalleryFileRequest,
	init?: RequestInit,
	failure?: (response: Response) => Error,
) {
	const connection = reconnection(file);
	let refusals = 0;
	while (true) {
		let problem: unknown;
		try {
			const response = await request(file, init);
			const { status } = response;
			const canPass =
				status >= 500 ||
				status === 408 ||
				status === 429 ||
				(status === 403 && ++refusals <= REFUSALS_TO_RETRY);
			if (!failure || !canPass) {
				connection.restored();
				return response;
			}
			void response.body?.cancel().catch(() => {});
			problem = failure(response);
		} catch (error) {
			problem = error;
		}
		await connection.waitAfter(problem);
	}
}

/** The entity tag, when it identifies exact bytes. Weak tags cannot validate a byte range. */
export function strongEtag(response: Response) {
	const etag = response.headers.get("etag");
	return etag?.startsWith('"') ? etag : null;
}

function isEncoded(response: Response) {
	const encoding = response.headers.get("content-encoding");
	return encoding !== null && encoding.toLowerCase() !== "identity";
}

/** The number of bytes a body should hold. An encoded length does not describe the decoded body. */
function bodySize(response: Response) {
	const value = response.headers.get("content-length");
	const bytes = value ? Number(value) : Number.NaN;
	return Number.isSafeInteger(bytes) && bytes >= 0 && !isEncoded(response) ? bytes : undefined;
}

type FileVersion = { etag: string; size: number };

/** The exact version a complete response holds, or null when its bytes cannot be continued. */
function fileVersion(response: Response): FileVersion | null {
	const etag = strongEtag(response);
	const size = bodySize(response);
	return etag && size !== undefined ? { etag, size } : null;
}

/** True only for exactly the missing end of the version already being saved. */
function continuesVersion(response: Response, { etag, size }: FileVersion, offset: number) {
	return (
		response.status === 206 &&
		strongEtag(response) === etag &&
		response.headers.get("content-range") === `bytes ${offset}-${size - 1}/${size}` &&
		!isEncoded(response) &&
		(bodySize(response) ?? size - offset) === size - offset
	);
}

/**
 * Yields a file's bytes in order. After a dropped connection it continues only
 * when the server proves the next bytes belong to the same version. Any doubt
 * starts the file over: an offset of zero after earlier bytes means everything
 * yielded before it must be discarded.
 */
async function* receiveGalleryFile(
	file: GalleryFileRequest,
	response: Response,
	failure: (response: Response) => Error,
) {
	const { signal, cancellationMessage } = file;
	const connection = reconnection(file);
	let version = fileVersion(response);
	let totalBytes = bodySize(response);
	let etag = strongEtag(response);
	let body = response.body;
	let offset = 0;
	let continued = false;
	let restarts = 0;

	while (true) {
		let dropped: unknown;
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
				if (continued && version && offset + value.byteLength > version.size) {
					version = null;
					void reader.cancel().catch(() => {});
					throw new Error("Gallery download continued past its end.");
				}
				yield { offset, bytes: value, totalBytes, etag };
				offset += value.byteLength;
				if (continued) connection.progressed();
			}
			if (totalBytes === undefined || offset >= totalBytes) return;
			dropped = new Error("Gallery download ended early.");
		} catch (error) {
			throwIfAborted(signal, cancellationMessage);
			if (version && offset === version.size) return;
			dropped = error;
		} finally {
			reader?.releaseLock();
		}

		while (true) {
			await connection.waitAfter(dropped);
			const resumable = offset > 0 ? version : null;
			let next: Response;
			try {
				next = await request(
					file,
					resumable
						? { headers: { Range: `bytes=${offset}-`, "If-Range": resumable.etag } }
						: undefined,
				);
			} catch (error) {
				dropped = error;
				continue;
			}

			continued = resumable !== null && continuesVersion(next, resumable, offset);
			if (!continued) {
				if (next.status !== 200) {
					void next.body?.cancel().catch(() => {});
					dropped = failure(next);
					// Not the rest of this version, so ask for the whole file instead.
					if (next.status === 206 || next.status === 416) version = null;
					else if (next.status < 500) throw dropped;
					continue;
				}
				if (offset > 0 && ++restarts > MAX_RESTARTS) {
					void next.body?.cancel().catch(() => {});
					throw dropped;
				}
				version = fileVersion(next);
				totalBytes = bodySize(next);
				etag = strongEtag(next);
				if (offset > 0) yield { offset: 0, bytes: new Uint8Array(0), totalBytes, etag };
				offset = 0;
			}
			connection.restored();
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
				onProgress?.(savedBytes, bodySize(response));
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
