import { createGrainRenderer, type GrainRenderer } from "./renderer";

type Message =
	| { canvases: OffscreenCanvas[] }
	| { width: number; height: number }
	| { active: boolean };

let renderer: GrainRenderer | null = null;

self.onmessage = ({ data }: MessageEvent<Message>) => {
	if ("canvases" in data) {
		renderer = createGrainRenderer(data.canvases[0]);
		// Reported to the page, which draws the grain itself instead.
		if (!renderer) throw new Error("WebGL is unavailable in this worker");
	} else if ("active" in data) renderer?.run(data.active);
	else renderer?.resize(data.width, data.height);
};
