/**
 * SvelteKit client hooks (audit #50a).
 *
 * Initializes Sentry on the browser side and routes uncaught client errors
 * through Sentry.handleErrorWithSentry. Safe no-op when PUBLIC_SENTRY_DSN
 * is empty.
 */

import { handleErrorWithSentry, init } from "@sentry/sveltekit";
import { navigating } from "$app/state";
import { env } from "$env/dynamic/public";
import { scrubPrivateCapabilityTelemetry } from "$lib/capabilityPrivacy";

init({
	dsn: env.PUBLIC_SENTRY_DSN,
	initialScope: {
		tags: { site: "angelsrest" },
	},
	tracesSampleRate: 0,
	sendDefaultPii: false,
	// Instagram's Android in-app browser injects iabjs:// scripts that throw
	// on unload ("Java object is gone"). Drop errors that originate there.
	denyUrls: [/^iabjs:\/\//],
	beforeBreadcrumb: scrubPrivateCapabilityTelemetry,
	beforeSend: scrubPrivateCapabilityTelemetry,
	beforeSendTransaction: scrubPrivateCapabilityTelemetry,
});

const sentryHandleError = handleErrorWithSentry();

/** False when unknown, so that a page which keeps failing cannot reload forever. */
function mayReloadOnce() {
	const [load] = performance.getEntriesByType("navigation");
	return load instanceof PerformanceNavigationTiming && load.type !== "reload";
}

/**
 * After a site update, files of the version this tab started with can be gone.
 * SvelteKit reports that for `url` in three cases: the visitor is going there, this
 * page is still starting, or a link was only hovered or touched. The last one must
 * leave the page alone, because a reload erases what the visitor has typed.
 */
function recoverFromMissingFile(url: URL) {
	const going = navigating.to?.url.href === url.href;
	if (url.href !== window.location.href) {
		if (going) window.location.assign(url);
	} else if (going || mayReloadOnce()) {
		window.location.reload();
	}
}

export const handleError: typeof sentryHandleError = (
	input: Parameters<typeof sentryHandleError>[0],
) => {
	const msg = input.error instanceof Error ? input.error.message : "";
	if (msg.includes("Failed to fetch dynamically imported module")) {
		recoverFromMissingFile(input.event.url);
		return;
	}
	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Sentry types expect server RequestEvent, but client passes NavigationEvent
	return sentryHandleError(input as any);
};
