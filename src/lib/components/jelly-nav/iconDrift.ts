import { stepInnerIcons } from "./innerIcons";
import type { Point, Spring } from "./motion";

export const ICON_SIZE = 10;
export const ICON_STROKE = 1.3;
const VIEW_BOX = 24;
// The cadence idle icons have always been drawn at.
const STEP = 1000 / 30;
/** How often the worker reports the icons, so the page never replays more. */
export const REPORT_STEPS = 600;

/** Icons advanced in fixed steps, so the page and a worker agree on every position. */
export interface IconDrift {
	icons: Spring[];
	/** Page time of step 0, in milliseconds. */
	start: number;
	step: number;
}

export interface IconScene {
	drift: IconDrift;
	outlines: string[][];
	color: string;
	/** How far the icons may spread when the sphere sits against an edge. */
	spread: Point;
	/** Where an undisplaced icon starts from both canvas edges, in CSS pixels. */
	inset: number;
	/** Canvas side, in device pixels. */
	size: number;
	pixelRatio: number;
}

export function advanceDrift(drift: IconDrift, now: number) {
	const last = Math.floor((now - drift.start) / STEP);
	// Only a suspended device falls this far behind; nobody saw the missing part.
	drift.step = Math.max(drift.step, last - 2 * REPORT_STEPS);
	while (drift.step < last) {
		drift.step++;
		stepInnerIcons(drift.icons, STEP / 1000, (drift.start + drift.step * STEP) / 1000);
	}
}

function roundedRect(x: number, y: number, width: number, height: number, r: number) {
	const corner = (dx: number, dy: number) => `a${r} ${r} 0 0 1 ${dx} ${dy}`;
	return `M${x + r} ${y}h${width - 2 * r}${corner(r, r)}v${height - 2 * r}${corner(-r, r)}h${2 * r - width}${corner(-r, -r)}v${2 * r - height}${corner(r, -r)}z`;
}

function outline(shape: Element): string | null {
	const read = (name: string) => Number(shape.getAttribute(name));
	const r = read("r");
	if (shape.localName === "path") return shape.getAttribute("d");
	if (shape.localName === "circle")
		return roundedRect(read("cx") - r, read("cy") - r, 2 * r, 2 * r, r);
	if (shape.localName === "rect")
		return roundedRect(read("x"), read("y"), read("width"), read("height"), read("rx"));
	return null;
}

/** Path data for each icon, or null when one uses a shape this cannot copy. */
export function iconOutlines(icons: Iterable<Element>): string[][] | null {
	const outlines = Array.from(icons, (icon) => Array.from(icon.children, outline));
	return outlines.flat().includes(null) ? null : (outlines as string[][]);
}

/** Strokes the icons exactly as their SVGs do. */
export function createIconPainter(context: OffscreenCanvasRenderingContext2D, scene: IconScene) {
	const { color, drift, inset, pixelRatio, size, spread } = scene;
	const icons = scene.outlines.map((paths) => paths.map((data) => new Path2D(data)));
	const zoom = (pixelRatio * ICON_SIZE) / VIEW_BOX;
	context.canvas.width = size;
	context.canvas.height = size;
	context.strokeStyle = color;
	context.lineWidth = ICON_STROKE;
	context.lineCap = "round";
	context.lineJoin = "round";
	return () => {
		context.setTransform(1, 0, 0, 1, 0, 0);
		context.clearRect(0, 0, size, size);
		icons.forEach((paths, i) => {
			const { x, y } = drift.icons[i];
			context.setTransform(
				zoom,
				0,
				0,
				zoom,
				(inset + x * spread.x) * pixelRatio,
				(inset + y * spread.y) * pixelRatio,
			);
			for (const path of paths) context.stroke(path);
		});
	};
}
