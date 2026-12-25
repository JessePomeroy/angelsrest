/**
 * Hands a canvas to a worker, so drawing it never needs a main-thread frame.
 * Returns null when the browser cannot do that, and calls `onFailure` when the
 * worker cannot load or breaks later.
 *
 * Either way the canvas may already belong to the worker, and such a canvas can
 * never be drawn from the main thread again: fall back to a new element.
 */
export function startCanvasWorker(
	canvas: HTMLCanvasElement,
	createWorker: () => Worker,
	onFailure: () => void,
): Worker | null {
	let worker: Worker | undefined;
	try {
		const offscreen = canvas.transferControlToOffscreen();
		const started = createWorker();
		worker = started;
		started.addEventListener(
			"error",
			(event) => {
				// Handled here by falling back; keep it out of global error reporting.
				event.preventDefault();
				started.terminate();
				onFailure();
			},
			{ once: true },
		);
		started.postMessage({ canvas: offscreen }, [offscreen]);
		return started;
	} catch {
		// No worker, no worker canvas, or one of them was refused.
		worker?.terminate();
		return null;
	}
}
