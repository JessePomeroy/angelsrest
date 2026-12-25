import { describe, expect, it } from "vitest";
import { applyPublicPageCache } from "./publicPageCache";

function event(
	route = "/gallery",
	options: {
		method?: string;
		headers?: HeadersInit;
		search?: string;
		isDataRequest?: boolean;
	} = {},
) {
	return {
		route: { id: route },
		request: new Request("https://www.angelsrest.online/gallery", {
			method: options.method,
			headers: options.headers,
		}),
		url: new URL(`https://www.angelsrest.online/gallery${options.search ?? ""}`),
		isDataRequest: options.isDataRequest ?? false,
	};
}
function response(headers: Record<string, string> = {}, status = 200) {
	return new Response("public fixture", {
		status,
		headers: { "content-type": "text/html; charset=utf-8", ...headers },
	});
}

describe("public HTML CDN cache", () => {
	it.each([
		"/",
		"/gallery",
		"/gallery/[slug]",
		"/blog",
		"/blog/[slug]",
	])("caches the reviewed public route %s for at most a minute", (route) => {
		const result = response();
		applyPublicPageCache(event(route), result);
		expect(result.headers.get("Vercel-CDN-Cache-Control")).toBe("public, s-maxage=60");
		expect(result.headers.get("Cache-Control")).toBe("public, max-age=0, must-revalidate");
	});
	it.each([
		"/shop",
		"/shop/[slug]",
		"/admin",
		"/delivery/[token]",
		"/portal/[token]",
		"/api/auth/[...all]",
		"/api/download",
		"/orders",
		"/unknown",
	])("never enables CDN caching for %s", (route) => {
		const result = response();
		applyPublicPageCache(event(route), result);
		expect(result.headers.has("Vercel-CDN-Cache-Control")).toBe(false);
	});
	it.each<NonNullable<Parameters<typeof event>[1]>>([
		{ method: "POST" },
		{ headers: { cookie: "session=fixture" } },
		{ headers: { authorization: "Bearer fixture" } },
		{ search: "?preview=true" },
		{ isDataRequest: true },
	])("does not cache personalized, queried, data or mutating requests: %j", (options) => {
		const result = response();
		applyPublicPageCache(event("/", options), result);
		expect(result.headers.has("Vercel-CDN-Cache-Control")).toBe(false);
	});
	it.each<Record<string, string>>([
		{ "set-cookie": "session=fixture" },
		{ "cache-control": "private, no-store" },
		{ "cache-control": "no-cache" },
		{ vary: "Cookie" },
		{ vary: "*" },
		{ "content-type": "application/json" },
		{ "cdn-cache-control": "no-store" },
	])("preserves response restrictions: %j", (headers) => {
		const result = response(headers);
		applyPublicPageCache(event(), result);
		expect(result.headers.has("Vercel-CDN-Cache-Control")).toBe(false);
	});
	it.each([400, 404, 500])("does not cache a %s response", (status) => {
		const result = response({}, status);
		applyPublicPageCache(event(), result);
		expect(result.headers.has("Vercel-CDN-Cache-Control")).toBe(false);
	});
});

describe("public page data reuse", () => {
	const mask = "x-sveltekit-invalidated";
	const page = '{"type":"data","nodes":[{"type":"skip"},{"type":"data","data":[{}],"uses":{}}]}\n';
	function dataEvent(route = "/gallery", search = `?${mask}=01`, headers: HeadersInit = {}) {
		// SvelteKit strips its own parameters from event.url but not from the request.
		const url = new URL(`https://www.angelsrest.online/gallery${search}`);
		const request = new Request(url, { headers });
		url.searchParams.delete(mask);
		return { route: { id: route }, request, url, isDataRequest: true };
	}
	async function cacheControl(event: ReturnType<typeof dataEvent>, body = page, init = {}) {
		const result = new Response(body, {
			headers: { "content-type": "application/json", "cache-control": "private, no-store" },
			...init,
		});
		await applyPublicPageCache(event, result);
		expect(result.headers.has("Vercel-CDN-Cache-Control")).toBe(false);
		expect(await result.text()).toBe(body);
		return result.headers.get("cache-control");
	}

	it.each([
		"/gallery",
		"/gallery/[slug]",
		"/blog",
		"/blog/[slug]",
	])("lets only the visitor's browser reuse %s data, for at most a minute", async (route) => {
		expect(await cacheControl(dataEvent(route))).toBe("private, max-age=60");
	});
	it.each([
		"/shop",
		"/shop/[slug]",
		"/about",
		"/cart",
		"/orders",
		"/admin",
		"/delivery/[token]",
		"/portal/[token]",
		"/invoice/[token]",
	])("never stores data for %s", async (route) => {
		expect(await cacheControl(dataEvent(route))).toBe("private, no-store");
	});
	it.each([
		["a signed-in request", dataEvent("/gallery", undefined, { cookie: "session=fixture" })],
		["an authorized request", dataEvent("/gallery", undefined, { authorization: "Bearer x" })],
		["a draft preview", dataEvent("/gallery/[slug]", `?draftPreview=fixture&${mask}=01`)],
		["a queried page", dataEvent("/blog", `?page=2&${mask}=01`)],
		["invalidateAll()", dataEvent("/gallery", `?${mask}=11`)],
		["a request for every node", dataEvent("/gallery", "")],
	])("does not store data for %s", async (_name, event) => {
		expect(await cacheControl(event)).toBe("private, no-store");
	});
	// SvelteKit sends all of these with status 200.
	it.each([
		[
			"a missing page",
			'{"type":"data","nodes":[{"type":"skip"},{"type":"error","error":{"message":"Post not found"},"status":404}]}',
		],
		[
			"an unavailable backend",
			'{"type":"data","nodes":[{"type":"error","error":{"message":"Unavailable"},"status":503}]}',
		],
		["a redirect", '{"type":"redirect","location":"/blog/new-slug"}'],
		["an unreadable body", "<!doctype html>"],
	])("does not store %s", async (_name, body) => {
		expect(await cacheControl(dataEvent(), body)).toBe("private, no-store");
	});
	it("does not store streamed data, error statuses or new cookies", async () => {
		const headers = { "content-type": "application/json", "cache-control": "private, no-store" };
		for (const init of [
			{ headers: { ...headers, "content-type": "text/sveltekit-data" } },
			{ headers: { ...headers, "set-cookie": "session=fixture" } },
			{ headers, status: 500 },
		]) {
			expect(await cacheControl(dataEvent(), page, init)).toBe("private, no-store");
		}
	});
	it("keeps a cache policy chosen by a loader", async () => {
		const headers = { "content-type": "application/json", "cache-control": "no-store" };
		expect(await cacheControl(dataEvent(), page, { headers })).toBe("no-store");
	});
});
