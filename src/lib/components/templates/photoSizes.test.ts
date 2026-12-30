import { render } from "svelte/server";
import { describe, expect, it } from "vitest";
import type { BlogImage, BlogPostDetail } from "$lib/blog/content";
import BehindTheScenes from "./BehindTheScenes.svelte";
import CaseStudy from "./CaseStudy.svelte";
import ClientStory from "./ClientStory.svelte";
import Standard from "./Standard.svelte";
import Technical from "./Technical.svelte";

const photo = (src: string, width: number, height: number): BlogImage => ({
	src,
	alt: src,
	width,
	height,
	caption: null,
	framing: null,
});

const post: BlogPostDetail = {
	siteUrl: "https://example.invalid",
	title: "A post",
	slug: "a-post",
	publishedAt: "2026-06-10T12:00:00Z",
	excerpt: "",
	presentation: "standard",
	author: null,
	categories: [],
	mainImage: photo("/main.webp", 1280, 960),
	seoTitle: null,
	seoDescription: null,
	brief: null,
	approach: null,
	outcome: null,
	credits: null,
	equipment: [],
	materials: [],
	body: [{ type: "image", image: photo("/inside.webp", 495, 600) }],
};

describe("blog post photos", () => {
	it.each([
		["standard", Standard],
		["behind the scenes", BehindTheScenes],
		["case study", CaseStudy],
		["client story", ClientStory],
		["technical", Technical],
	])("give the browser their size in a %s post, so the text does not jump", (_, Template) => {
		const { body } = render(Template, { props: { post } });
		const sizeOf = (src: string) => {
			const tag = new RegExp(`<img[^>]*src="${src}"[^>]*>`).exec(body)?.[0] ?? "";
			return [/width="(\d+)"/.exec(tag)?.[1], /height="(\d+)"/.exec(tag)?.[1]];
		};
		expect(sizeOf("/main.webp")).toEqual(["1280", "960"]);
		expect(sizeOf("/inside.webp")).toEqual(["495", "600"]);
	});
});
