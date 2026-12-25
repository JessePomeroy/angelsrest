import type { RequestEvent } from "@sveltejs/kit";

// These loaders return published public content only. Shop, auth and capability
// routes are intentionally excluded. Add a route only after reviewing its loader.
const PUBLIC_PAGE_ROUTES = new Set(["/", "/gallery", "/gallery/[slug]", "/blog", "/blog/[slug]"]);
type CacheEvent = Pick<RequestEvent, "request" | "url" | "isDataRequest"> & {
	route: { id: string | null };
};

export async function applyPublicPageCache(event: CacheEvent, response: Response): Promise<void> {
	if (!PUBLIC_PAGE_ROUTES.has(event.route.id ?? "") || event.url.search) return;
	if (!["GET", "HEAD"].includes(event.request.method) || response.status !== 200) return;
	if (event.request.headers.has("authorization") || event.request.headers.has("cookie")) return;
	if (response.headers.has("set-cookie")) return;
	if (event.isDataRequest) return allowPageDataReuse(event.request, response);
	if (!response.headers.get("content-type")?.startsWith("text/html")) return;
	if (/\b(private|no-store|no-cache)\b/i.test(response.headers.get("cache-control") ?? "")) return;
	const vary = (response.headers.get("vary") ?? "")
		.toLowerCase()
		.split(",")
		.map((value) => value.trim())
		.filter(Boolean);
	if (vary.some((value) => value !== "accept-encoding")) return;
	if (response.headers.has("cdn-cache-control") || response.headers.has("vercel-cdn-cache-control"))
		return;
	// Only Vercel's CDN caches the HTML. Browsers must revalidate, and no stale
	// window extends the maximum one-minute delay for newly published content.
	response.headers.set("Cache-Control", "public, max-age=0, must-revalidate");
	response.headers.set("Vercel-CDN-Cache-Control", "public, s-maxage=60");
}

/**
 * Lets the visitor's own browser reuse a page's data for the same minute the HTML
 * may be old, so returning to a page needs no request. `private` keeps it off the CDN.
 */
async function allowPageDataReuse(request: Request, response: Response): Promise<void> {
	// A leading 0 means the browser kept its root layout data, as every ordinary
	// navigation does. invalidateAll() asks for all nodes and must reach the server.
	// invalidate(key) would look like a navigation, so these loaders must not use depends().
	const wanted = new URL(request.url).searchParams.get("x-sveltekit-invalidated");
	if (!wanted?.startsWith("0")) return;
	// Replace only SvelteKit's own default, never a policy a loader chose.
	if (response.headers.get("cache-control") !== "private, no-store") return;
	if (!(await isPageData(response.clone()))) return;
	response.headers.set("Cache-Control", "private, max-age=60");
}

/** SvelteKit also answers 200 for redirects and failed loaders; only the body tells them apart. */
async function isPageData(response: Response): Promise<boolean> {
	if (response.headers.get("content-type") !== "application/json") return false;
	try {
		const body: { type?: string; nodes?: ({ type?: string } | null)[] } = await response.json();
		return (
			body.type === "data" &&
			Array.isArray(body.nodes) &&
			body.nodes.every((node) => node === null || node.type === "data" || node.type === "skip")
		);
	} catch {
		return false;
	}
}
