import type { GalleryDownloadImage } from "./downloadPlan";
import {
	fetchGalleryFile,
	saveGalleryFile,
	strongEtag,
	type GalleryConnection,
	type GalleryFileRequest,
} from "./downloadTransfer";
import { throwIfAborted, type FileSystemWritableFileStreamLike } from "./downloadWritable";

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
	const fileRequest = (url: string): GalleryFileRequest => ({
		window,
		url,
		signal,
		cancellationMessage: CANCELLATION_MESSAGE,
		onConnection,
	});

	const kept = await findSavedImages({ directory, images, saved, fileRequest, reportCompleted });

	for (const image of images) {
		if (kept.has(image)) continue;
		throwIfAborted(signal, CANCELLATION_MESSAGE);
		if (!image.downloadUrl) {
			throw new Error(`Downloads are disabled for ${image.filename}.`);
		}

		const file = fileRequest(image.downloadUrl);
		const failure = () => new Error(`Failed to download ${image.filename}.`);
		const response = await fetchGalleryFile(file);
		if (response.status !== 200) throw failure();

		// The request may have waited for a connection, so choose the unused name only now.
		const filename = await uniqueFilename(directory, image.filename, seenNames);
		const handle = await directory.getFileHandle(filename, { create: true });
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

		throwIfAborted(signal, CANCELLATION_MESSAGE);
		reportCompleted(filename);
	}
}
