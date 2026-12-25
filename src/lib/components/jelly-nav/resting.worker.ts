import {
	advanceDrift,
	createIconPainter,
	type IconDrift,
	type IconScene,
	REPORT_STEPS,
} from "./iconDrift";
import { createRestingWater } from "./restingWater";
import type { WaterScene } from "./surface";

/** What an untouched sphere shows, handed over by the page. */
export interface RestingScene {
	id: number;
	timeOrigin: number;
	water: WaterScene | null;
	icons: IconScene | null;
}
export type RestingMessage = { canvases: OffscreenCanvas[] } | { scene: RestingScene | null };
/** Sent once the scene is on screen, then now and again with the icons' state. */
export interface RestingReport {
	id: number;
	drift: IconDrift | null;
}

const FRAME_INTERVAL = 1000 / 30;

let waterCanvas: OffscreenCanvas;
let iconContext: OffscreenCanvasRenderingContext2D | null;
let water: ReturnType<typeof createRestingWater> | undefined;
let frame: ReturnType<typeof setTimeout> | undefined;

// Errors anywhere here reach the page, which goes back to drawing by itself.
function start({ id, timeOrigin, water: waterScene, icons }: RestingScene) {
	if (waterScene) {
		water ??= createRestingWater(waterCanvas);
		water.setScene(waterScene);
	}
	if (icons && !iconContext) throw new Error("Canvas is unavailable in this worker");
	const paintIcons = icons && iconContext && createIconPainter(iconContext, icons);
	let frames = 0;
	(function draw() {
		// Same clock as the page's animation frames, so all motion carries on in phase.
		const now = performance.timeOrigin + performance.now() - timeOrigin;
		if (waterScene) water?.draw(now / 1000);
		if (icons) advanceDrift(icons.drift, now);
		paintIcons?.();
		// By the second frame the first has reached the screen; the page can swap.
		if (frames === 1 || (icons && frames > 0 && frames % REPORT_STEPS === 0))
			self.postMessage({ id, drift: icons?.drift ?? null } satisfies RestingReport);
		frames++;
		frame = setTimeout(draw, FRAME_INTERVAL);
	})();
}

self.onmessage = ({ data }: MessageEvent<RestingMessage>) => {
	if ("canvases" in data) {
		waterCanvas = data.canvases[0];
		iconContext = data.canvases[1].getContext("2d");
		return;
	}
	clearTimeout(frame);
	if (data.scene) start(data.scene);
};
