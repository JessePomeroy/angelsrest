import { describe, expect, it } from "vitest";
import { cartThumbnail } from "../shop/cartThumbnail";

const asset =
	"https://media.angelsrest.online/sites/angelsrest.online/web/10000000-0000-4000-8000-000000000001";

describe("cartThumbnail", () => {
	it.each(["card", "display-1280", "display-2048", "display-2560"])(
		"offers the two small files for a saved %s address",
		(file) => {
			expect(cartThumbnail(`${asset}/${file}.webp`)).toEqual({
				src: `${asset}/thumb.webp`,
				srcset: `${asset}/thumb.webp 320w, ${asset}/card.webp 768w`,
			});
		},
	);

	it.each([
		"",
		"https://cdn.example.com/photo/display-2560.webp",
		`${asset}/master.webp`,
		`${asset}/display-2560.webp?v=2`,
		`${asset}/display-2560.jpg`,
		`${asset}/nested/display-2560.webp`,
		`${asset.replace("https:", "http:")}/display-2560.webp`,
		`${asset.replace("sites/angelsrest.online", "sites/other.example")}/display-2560.webp`,
		`${asset.replace("-4000-", "-1000-")}/display-2560.webp`,
		`https://evil.example/?${asset}/display-2560.webp`,
		`${asset}/display-2560.webp 1x, https://evil.example/x`,
	])("leaves %j alone", (url) => {
		expect(cartThumbnail(url)).toBeNull();
	});
});
