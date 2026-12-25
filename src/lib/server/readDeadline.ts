import { error } from "@sveltejs/kit";

const READ_LIMIT_MS = 10_000;

/**
 * Wait for a read, but answer with a retryable 503 when the provider never
 * does. Without this, a stalled call holds the request until the platform ends
 * it at 30 s.
 *
 * Use it for reads and for writes that are safe to repeat. It stops waiting and
 * does not cancel the call, so a write given up on here may still take effect.
 */
export async function readWithin<T>(read: Promise<T>, limitMs = READ_LIMIT_MS): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const limit = new Promise<void>((resolve) => {
		timer = setTimeout(resolve, limitMs);
	}).then(() => {
		// SvelteKit reports only unexpected errors, so this one has to say so itself.
		console.error(`Gave up on a read after ${limitMs} ms`);
		error(503, "This is taking too long. Please try again.");
	});
	try {
		return await Promise.race([read, limit]);
	} finally {
		clearTimeout(timer);
	}
}
