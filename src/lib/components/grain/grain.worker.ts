import { createGrainRenderer, type GrainRenderer } from "./renderer";

export type GrainMessage =
	| { canvas: OffscreenCanvas }
	| { width: number; height: number }
	| { active: boolean };

let renderer: GrainRenderer | null = null;

self.onmessage = ({ data }: MessageEvent<GrainMessage>) => {
	if ("canvas" in data) {
		renderer = createGrainRenderer(data.canvas);
		// Reported to the page, which draws the grain itself instead.
		if (!renderer) throw new Error("WebGL is unavailable in this worker");
	} else if ("active" in data) renderer?.run(data.active);
	else renderer?.resize(data.width, data.height);
};
