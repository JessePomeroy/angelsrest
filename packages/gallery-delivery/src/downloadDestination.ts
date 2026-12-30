import type { GalleryDownloadImage } from "./downloadPlan";
import {
	fetchGalleryFile,
	saveGalleryFile,
	strongEtag,
	type GalleryConnection,
	type GalleryFileRequest,
} from "./downloadTransfer";
import {
	abortReason,
	throwIfAborted,
	type FileSystemWritableFileStreamLike,
} from "./downloadWritable";

export type { GalleryConnection } from "./downloadTransfer";

type DirectoryPickerWindow = Window &
	typeof globalThis & {
		showDirectoryPicker?: () => Promise<FileSystemDirectoryHandleLike>;
	};

type FileSystemDirectoryHandleLike = {
	getFileHandle: (
		name: string,
		options?: { create?: boolean },
	) => Promise<FileSystemFileHandleLike>;
	isSameEntry?: (other: FileSystemDirectoryHandleLike) => Promise<boolean>;
	removeEntry?: (name: string) => Promise<void>;
	requestPermission?: (options: { mode: "readwrite" }) => Promise<PermissionState>;
};

type FileSystemFileHandleLike = {
	createWritable: () => Promise<FileSystemWritableFileStreamLike>;
	getFile?: () => Promise<{ size: number; lastModified: number }>;
};

/** What a finished file looked like on disk, and which stored version it holds. */
type SavedImage = {
	filename: string;
	etag: string;
	size: number;
	lastModified: number;
};

export type GalleryFolderDownloadProgress = {
	completed: number;
	total: number;
	filename: string;
};

const CANCELLATION_MESSAGE = "Gallery download canceled.";
const CONCURRENT_CHECKS = 6;
const CONCURRENT_SAVES = 4;

/**
 * The most recent folder and the files this page finished there. Only files we
 * wrote are remembered: a matching name or size alone cannot identify a photo.
 */
let recentFolder: {
	directory: FileSystemDirectoryHandleLike;
	saved: Map<string, SavedImage>;
} | null = null;

export function canChooseGalleryDownloadDirectory(win: Window & typeof globalThis = window) {
	return typeof (win as DirectoryPickerWindow).showDirectoryPicker === "function";
}

function safeFilename(filename: string) {
	return filename.replace(/[\\/:*?"<>|]/g, "_").trim() || "download";
}

function candidateFilename(filename: string, index: number) {
	if (index === 0) return filename;

	const dotIndex = filename.lastIndexOf(".");
	if (dotIndex <= 0) return `${filename}-${index + 1}`;
	return `${filename.slice(0, dotIndex)}-${index + 1}${filename.slice(dotIndex)}`;
}

async function fileExists(directory: FileSystemDirectoryHandleLike, filename: string) {
	try {
		await directory.getFileHandle(filename);
		return true;
	} catch (error) {
		if (error instanceof DOMException && error.name === "NotFoundError") return false;
		throw error;
	}
}

async function uniqueFilename(
	directory: FileSystemDirectoryHandleLike,
	filename: string,
	seen: Set<string>,
) {
	const safeName = safeFilename(filename);

	for (let index = 0; index < 10_000; index++) {
		const candidate = candidateFilename(safeName, index);
		const normalized = candidate.toLowerCase();
		if (seen.has(normalized)) continue;
		if (await fileExists(directory, candidate)) continue;

		seen.add(normalized);
		return candidate;
	}

	throw new Error(`Could not find an unused filename for ${filename}.`);
}

async function savedImagesIn(directory: FileSystemDirectoryHandleLike) {
	if (!recentFolder || !(await directory.isSameEntry?.(recentFolder.directory))) {
		recentFolder = { directory, saved: new Map() };
	}
	return recentFolder.saved;
}

async function fileDetails(directory: FileSystemDirectoryHandleLike, filename: string) {
	try {
		return await (await directory.getFileHandle(filename)).getFile?.();
	} catch {
		return undefined;
	}
}

/** True when the file is untouched since we saved it and the gallery still serves that version. */
async function isStillSaved(
	directory: FileSystemDirectoryHandleLike,
	image: SavedImage,
	file: GalleryFileRequest,
) {
	const details = await fileDetails(directory, image.filename);
	if (details?.size !== image.size || details.lastModified !== image.lastModified) return false;

	const response = await fetchGalleryFile(file, { method: "HEAD", cache: "no-store" });
	return response.ok && strongEtag(response) === image.etag;
}

/** Finds the images an earlier attempt already finished, checking a few at a time. */
async function findSavedImages({
	directory,
	images,
	saved,
	fileRequest,
	reportCompleted,
}: {
	directory: FileSystemDirectoryHandleLike;
	images: GalleryDownloadImage[];
	saved: Map<string, SavedImage>;
	fileRequest: (url: string) => GalleryFileRequest;
	reportCompleted: (filename: string) => void;
}) {
	const kept = new Set<GalleryDownloadImage>();
	const unchecked = images.filter((image) => saved.has(image.r2Key));
	const check = async () => {
		for (let image = unchecked.shift(); image; image = unchecked.shift()) {
			const previous = saved.get(image.r2Key);
			if (!previous || !image.downloadUrl) continue;
			try {
				if (!(await isStillSaved(directory, previous, fileRequest(image.downloadUrl)))) continue;
			} catch (error) {
				unchecked.length = 0;
				throw error;
			}
			kept.add(image);
			reportCompleted(previous.filename);
		}
	};
	// Let started checks settle first, so none reports progress after a failure.
	const checks = await Promise.allSettled(Array.from({ length: CONCURRENT_CHECKS }, check));
	for (const result of checks) if (result.status === "rejected") throw result.reason;
	return kept;
}

/** A failed save leaves the empty file that reserved its name. Never remove one with content. */
async function removeEmptyFile(directory: FileSystemDirectoryHandleLike, filename: string) {
	try {
		if ((await fileDetails(directory, filename))?.size === 0) {
			await directory.removeEntry?.(filename);
		}
	} catch {
		// Preserve the original download failure or cancellation.
	}
}

type Transfer = Pick<GalleryFileRequest, "onConnection" | "signal">;
type ActiveSave = { controller: AbortController; connection: GalleryConnection };

/**
 * Saves a few images at a time. As when saving one by one, a failure lets the images before it
 * finish and stops the ones after it, though some of those may be saved already. Settles once
 * every started save has ended, so nothing is left half written.
 */
async function saveSeveral({
	images,
	onConnection,
	save,
	signal,
}: {
	images: GalleryDownloadImage[];
	onConnection?: (connection: GalleryConnection) => void;
	save: (image: GalleryDownloadImage, transfer: Transfer) => Promise<void>;
	signal?: AbortSignal;
}) {
	const active = new Map<number, ActiveSave>();
	let next = 0;
	let failed: { index: number; error: unknown } | undefined;
	const stopFrom = (first: number, reason: unknown) => {
		for (const [index, { controller }] of active) if (index >= first) controller.abort(reason);
	};
	const fail = (index: number, error: unknown) => {
		if (!failed || index < failed.index) failed = { index, error };
		stopFrom(index, error);
	};

	// The connection counts as lost only while no save is receiving.
	let reported: GalleryConnection = "connected";
	const reportConnection = (current: ActiveSave, connection: GalleryConnection) => {
		current.connection = connection;
		const receiving = [...active.values()].some((other) => other.connection === "connected");
		if (receiving && reported === "connected") return;
		reported = receiving ? "connected" : connection;
		onConnection?.(reported);
	};

	const workers: Promise<void>[] = [];
	const work = async () => {
		while (next < images.length && !failed && !signal?.aborted) {
			const index = next++;
			const current: ActiveSave = { controller: new AbortController(), connection: "connected" };
			active.set(index, current);
			try {
				await save(images[index], {
					onConnection: (connection) => reportConnection(current, connection),
					signal: current.controller.signal,
				});
			} catch (error) {
				fail(index, error);
			} finally {
				active.delete(index);
			}
			// Start with one image, so that on a slow connection the first is not later than before.
			if (workers.length < CONCURRENT_SAVES) workers.push(work());
		}
	};

	const cancel = () => stopFrom(0, abortReason(signal, CANCELLATION_MESSAGE));
	signal?.addEventListener("abort", cancel);
	workers.push(work());
	// Also waits for the workers added meanwhile.
	for (const worker of workers) await worker;
	signal?.removeEventListener("abort", cancel);

	if (failed) throw failed.error;
	if (next < images.length) throwIfAborted(signal, CANCELLATION_MESSAGE);
}

export async function saveGalleryImagesToDirectory({
	images,
	window,
	onConnection,
	onProgress,
	signal,
}: {
	images: GalleryDownloadImage[];
	window: Window & typeof globalThis;
	onConnection?: (connection: GalleryConnection) => void;
	onProgress?: (progress: GalleryFolderDownloadProgress) => void;
	signal?: AbortSignal;
}) {
	const directoryPicker = (window as DirectoryPickerWindow).showDirectoryPicker;
	if (!directoryPicker) {
		throw new Error("Folder downloads are not supported in this browser.");
	}

	throwIfAborted(signal, CANCELLATION_MESSAGE);
	const directory = await directoryPicker();
	throwIfAborted(signal, CANCELLATION_MESSAGE);
	// Browsers allow this prompt only soon after a click, and the first photo may have to
	// wait for a connection. A refusal surfaces when the first file is created.
	await directory.requestPermission?.({ mode: "readwrite" });
	const saved = await savedImagesIn(directory);
	const seenNames = new Set<string>();
	let completed = 0;
	const reportCompleted = (filename: string) => {
		completed += 1;
		onProgress?.({ completed, total: images.length, filename });
	};
	const fileRequest = (
		url: string,
		transfer: Transfer = { onConnection, signal },
	): GalleryFileRequest => ({
		window,
		url,
		cancellationMessage: CANCELLATION_MESSAGE,
		...transfer,
	});

	const kept = await findSavedImages({ directory, images, saved, fileRequest, reportCompleted });

	// Only folder lookups take turns, so names follow gallery order and are never given twice.
	// Downloads never wait for each other: several held back could keep the server too busy to
	// answer the one they wait for.
	let lookups: Promise<unknown> = Promise.resolve();
	const inTurn = <T>(lookup: () => Promise<T>) => {
		const result = lookups.then(lookup);
		lookups = result.catch(() => {});
		return result;
	};

	const save = async (image: GalleryDownloadImage, transfer: Transfer) => {
		if (!image.downloadUrl) {
			throw new Error(`Downloads are disabled for ${image.filename}.`);
		}

		const chooseName = () => uniqueFilename(directory, image.filename, seenNames);
		const chosen = await inTurn(chooseName);
		const file = fileRequest(image.downloadUrl, transfer);
		const failure = () => new Error(`Failed to download ${image.filename}.`);
		const response = await fetchGalleryFile(file, undefined, failure);
		if (response.status !== 200) throw failure();

		const { filename, handle } = await inTurn(async () => {
			throwIfAborted(transfer.signal, CANCELLATION_MESSAGE);
			// The request may have waited for a connection while another file took the name.
			const filename = (await fileExists(directory, chosen)) ? await chooseName() : chosen;
			return { filename, handle: await directory.getFileHandle(filename, { create: true }) };
		});
		let version: { etag: string | null; size: number };
		try {
			version = await saveGalleryFile({
				file,
				response,
				writable: await handle.createWritable(),
				failure,
			});
		} catch (error) {
			await removeEmptyFile(directory, filename);
			throw error;
		}

		const details = version.etag ? await fileDetails(directory, filename) : undefined;
		if (version.etag && details?.size === version.size) {
			saved.set(image.r2Key, {
				filename,
				etag: version.etag,
				size: details.size,
				lastModified: details.lastModified,
			});
		}

		throwIfAborted(transfer.signal, CANCELLATION_MESSAGE);
		reportCompleted(filename);
	};

	const missing = images.filter((image) => !kept.has(image));
	// The first photo can take a while, so say that the folder was accepted.
	if (missing[0] && completed === 0) {
		onProgress?.({ completed, total: images.length, filename: missing[0].filename });
	}
	await saveSeveral({ images: missing, onConnection, save, signal });
}
