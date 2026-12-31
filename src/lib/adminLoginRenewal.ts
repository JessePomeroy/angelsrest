/** What Better Auth answers when asked for a Convex login token. */
type TokenAnswer = {
	data: { token?: string | null } | null;
	error?: { status: number } | null;
};

export const FIRST_WAIT_MS = 500;
export const LONGEST_WAIT_MS = 30_000;

/** Timed out, too many requests or broken: the server never got to checking the session. */
const couldNotCheck = (status = 0) => status === 408 || status === 429 || status >= 500;

/**
 * Waits for `delay`, or less if the connection returns or the tab is shown again.
 * Without a delay it waits for one of those two. Resolves true when one of them ended the wait.
 */
function pause(delay: number | undefined, stopped: AbortSignal) {
	return new Promise<boolean>((resolve) => {
		const listening = new AbortController();
		const finish = (resumed: boolean) => {
			clearTimeout(timer);
			listening.abort();
			resolve(resumed);
		};
		const timer = delay === undefined ? undefined : setTimeout(() => finish(false), delay);
		const { signal } = listening;
		window.addEventListener("online", () => finish(true), { signal });
		document.addEventListener(
			"visibilitychange",
			() => {
				if (document.visibilityState === "visible") finish(true);
			},
			{ signal },
		);
		stopped.addEventListener("abort", () => finish(false), { signal });
	});
}

/**
 * Asks for the login token that Convex needs about every 15 minutes, and asks
 * again while the server cannot be reached or cannot check the session.
 *
 * Convex ends the login when `fetchAccessToken` returns null and waits for ever
 * when it throws. So null is only for a server that did answer without a token,
 * and it is passed on at once. Meanwhile the page keeps what it already shows:
 * Convex and the save endpoints check the login themselves and refuse an ended one.
 */
export function createLoginRenewal(requestToken: () => Promise<TokenAnswer>) {
	let current: AbortController | undefined;

	const stop = () => current?.abort();

	async function fetchAccessToken() {
		// Convex uses only the answer to its newest call.
		stop();
		current = new AbortController();
		const { signal } = current;
		let wait = FIRST_WAIT_MS;
		while (true) {
			const answer = await requestToken().catch(() => null);
			if (signal.aborted) return null;
			if (answer && !couldNotCheck(answer.error?.status)) return answer.data?.token ?? null;
			// An answer proves there is a connection, whatever the browser believes.
			const offline = answer === null && !navigator.onLine;
			const resumed = await pause(offline ? undefined : wait, signal);
			if (signal.aborted) return null;
			wait = resumed ? FIRST_WAIT_MS : Math.min(wait * 2, LONGEST_WAIT_MS);
		}
	}

	return { fetchAccessToken, stop };
}
