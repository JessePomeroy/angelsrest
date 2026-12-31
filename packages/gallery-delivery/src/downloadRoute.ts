import type { GalleryDownloadPlan } from "./downloadPlan";

export type GalleryDownloadRoute = "browserZip" | "folder" | "default" | "preparedZip";

export function chooseGalleryDownloadRoute({
	chooseLocation,
	folderDownloadsSupported,
	planType,
	targetCount,
	zipFileDownloadsSupported,
}: {
	chooseLocation: boolean;
	folderDownloadsSupported: boolean;
	planType: GalleryDownloadPlan["type"];
	targetCount: number;
	zipFileDownloadsSupported: boolean;
}): GalleryDownloadRoute {
	// Photos go into a folder one file each, so the size and file limits of a ZIP do not apply.
	if (chooseLocation && folderDownloadsSupported) return "folder";
	if (planType === "tooLarge") return "preparedZip";
	if (chooseLocation && targetCount > 1 && zipFileDownloadsSupported) return "browserZip";
	return "default";
}
