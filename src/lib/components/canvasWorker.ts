/**
 * Hands canvases to a worker so drawing them never needs a main-thread frame.
 * Returns null, leaving them untouched, when the browser cannot do that.
 *
 * A transferred canvas can never be drawn from the main thread again. Workers
 * therefore throw when they cannot draw, and `onFailure` must use new elements.
 */
export function startCanvasWorker(
	canvases: HTMLCanvasElement[],
	createWorker: () => Worker,
	onFailure: () => void,
): Worker | null {
	if (
		typeof Worker === "undefined" ||
		!("transferControlToOffscreen" in HTMLCanvasElement.prototype)
	)
		return null;
	let worker: Worker;
	try {
		worker = createWorker();
	} catch {
		return null;
	}
	worker.addEventListener(
		"error",
		(event) => {
			// Handled here by falling back; keep it out of global error reporting.
			event.preventDefault();
			worker.terminate();
			onFailure();
		},
		{ once: true },
	);
	const offscreen = canvases.map((canvas) => canvas.transferControlToOffscreen());
	worker.postMessage({ canvases: offscreen }, offscreen);
	return worker;
}
