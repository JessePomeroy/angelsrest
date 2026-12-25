import {
	advanceDrift,
	createIconPainter,
	type IconDrift,
	type IconScene,
	REPORT_STEPS,
} from "./iconDrift";

export interface RestingIcons extends IconScene {
	id: number;
	/** The page's own clock origin, so all motion carries on in phase. */
	timeOrigin: number;
}
export type RestingMessage = { canvas: OffscreenCanvas } | { icons: RestingIcons | null };
/** Sent once the icons are on screen, then now and again with their state. */
export interface RestingReport {
	id: number;
	drift: IconDrift;
}

const FRAME_INTERVAL = 1000 / 30;

let context: OffscreenCanvasRenderingContext2D | null = null;
let frame: ReturnType<typeof setTimeout> | undefined;

function start(target: OffscreenCanvasRenderingContext2D, icons: RestingIcons) {
	const paint = createIconPainter(target, icons);
	let frames = 0;
	(function draw() {
		advanceDrift(icons.drift, performance.timeOrigin + performance.now() - icons.timeOrigin);
		paint();
		// By the second frame the first has reached the screen; the page can swap.
		if (frames === 1 || (frames > 0 && frames % REPORT_STEPS === 0))
			self.postMessage({ id: icons.id, drift: icons.drift } satisfies RestingReport);
		frames++;
		frame = setTimeout(draw, FRAME_INTERVAL);
	})();
}

self.onmessage = ({ data }: MessageEvent<RestingMessage>) => {
	if ("canvas" in data) {
		context = data.canvas.getContext("2d");
		return;
	}
	clearTimeout(frame);
	// Without a context nothing is reported, so the page keeps drawing the icons.
	if (data.icons && context) start(context, data.icons);
};
