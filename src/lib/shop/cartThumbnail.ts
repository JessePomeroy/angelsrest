// Cart lines save the largest product image (display-2560). That URL is part of the
// line-merge key and of carts already in localStorage, so the small file is chosen
// here, at render time. The media Worker writes every size of an asset before the
// asset can be published; anything that is not our own media URL is left alone.
const OWN_MEDIA =
	/^(https:\/\/media\.angelsrest\.online\/sites\/angelsrest\.online\/web\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/(?:card|display-(?:1280|2048|2560))\.webp$/;

export function cartThumbnail(imageUrl: string) {
	const asset = OWN_MEDIA.exec(imageUrl)?.[1];
	if (!asset) return null;
	return {
		src: `${asset}/thumb.webp`,
		srcset: `${asset}/thumb.webp 320w, ${asset}/card.webp 768w`,
	};
}
