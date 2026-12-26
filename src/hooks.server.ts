/**
 * SvelteKit Server Hooks
 *
 * Composes:
 * - Security headers
 * - Server error capture through @sentry/node (audit #50a — no perf tracing)
 *
 * The Sentry init itself lives in `instrumentation.server.ts` per SvelteKit
 * 2.31+ pattern. This file only captures unexpected server errors.
 */

import { captureException, flush, withIsolationScope } from "@sentry/node";
import type { Handle, HandleServerError } from "@sveltejs/kit";
import { env } from "$env/dynamic/private";
import { getContentSecurityPolicy } from "$lib/config/securityPolicy";
import { applyCapabilityResponsePrivacy } from "$lib/server/capabilityResponsePrivacy";
import { applyPublicPageCache } from "$lib/server/publicPageCache";
import { isStagingEnvironment } from "$lib/server/runtimeConfig";

function addSecurityHeaders(response: Response, pathname: string): Response {
	const cloned = new Response(response.body, response);
	cloned.headers.set("X-Frame-Options", "DENY");
	cloned.headers.set("X-Content-Type-Options", "nosniff");
	cloned.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
	cloned.headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
	cloned.headers.set(
		"Content-Security-Policy",
		// Origin allowlist by directive — every entry below was added because
		// some real piece of the site needed it. Verify before extending.
		//
		// - Fontshare CSS lives at api.fontshare.com and the font binaries at
		//   cdn.fontshare.com. Both origins must be allowed or the browser
		//   silently blocks the fonts and falls back to system default. Lesson
		//   from the 2026-04-09 Fontshare hotfix (`feedback_csp_verify_origins`).
		// - Sentry ingest (audit #50a) lives at *.ingest.sentry.io with regional
		//   variants like *.ingest.us.sentry.io. The wildcard *.sentry.io covers
		//   both. Without this entry, Sentry's SDK initializes successfully but
		//   every captured exception is silently CSP-blocked at the connect-src
		//   layer — the SDK tries to POST envelopes to ingest and the browser
		//   refuses. Caught during end-to-end Sentry verification 2026-04-11
		//   (which is exactly the kind of mistake `feedback_csp_verify_origins`
		//   was written to prevent).
		// - Cloudflare's Turnstile reference requires challenges.cloudflare.com
		//   in both script-src and frame-src for the managed widget.
		// - Private delivery-gallery videos stream from the gallery worker. Media
		//   does not inherit img-src, so that exact origin is also in media-src.
		pathname.startsWith("/api/admin/gmail/attachments/")
			? "default-src 'none'; sandbox"
			: getContentSecurityPolicy(env.GALLERY_WORKER_URL),
	);
	applyCapabilityResponsePrivacy(cloned.headers, pathname);
	return cloned;
}

const appHandle: Handle = async ({ event, resolve }) => {
	const staging = isStagingEnvironment();
	const response = await resolve(event);

	// Skip security headers for auth API routes — the auth library sets its
	// own Content-Type / Cache-Control on these responses and mutating the
	// headers here would clobber them.
	if (event.url.pathname.startsWith("/api/auth")) {
		return response;
	}

	const secured = addSecurityHeaders(response, event.url.pathname);
	if (staging) secured.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
	await applyPublicPageCache(event, secured);
	if (
		event.url.searchParams.has("draftPreview") ||
		event.url.pathname.startsWith("/api/admin/draft-preview/")
	) {
		secured.headers.set("Cache-Control", "private, no-store");
		secured.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
		secured.headers.set("Referrer-Policy", "no-referrer");
		secured.headers.delete("Vercel-CDN-Cache-Control");
		secured.headers.delete("CDN-Cache-Control");
	}
	return secured;
};

export const handle: Handle = (input) =>
	withIsolationScope((scope) => {
		scope.setTag("route", input.event.route.id ?? input.event.url.pathname);
		scope.setTag("method", input.event.request.method);
		return appHandle(input);
	});

function isExpectedClientError(input: Parameters<HandleServerError>[0]): boolean {
	if (input.status >= 400 && input.status < 500) return true;

	const hasNoRouteId = !input.event.route?.id;
	const stack = input.error instanceof Error ? input.error.stack : "";
	return hasNoRouteId && Boolean(stack?.startsWith("Error: Not found:"));
}

export const handleError: HandleServerError = async (input) => {
	if (!isExpectedClientError(input)) {
		captureException(input.error, {
			mechanism: {
				type: "auto.function.sveltekit.handle_error",
				handled: false,
			},
		});
		await flush(2000);
	}

	if (input.error instanceof Error) {
		console.error(input.error.stack);
	} else {
		console.error(input.error);
	}
};
