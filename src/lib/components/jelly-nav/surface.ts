import { BUBBLE_RADIUS, DOCK_RADIUS, type Point } from "./motion";
import fragmentShader from "./surface.frag.glsl?raw";

interface SurfaceFrame {
	center: Point;
	drops: readonly Point[];
	open: number;
	velocity: Point;
	compression: Point;
	viewport: { width: number; height: number };
	time: number;
	agitation: number;
	ambientRipple: number;
	dark: boolean;
	warmth: number;
}

export interface WaterSurface {
	draw(frame: SurfaceFrame): boolean;
	dispose(): void;
}

const vertexShader = `#version 300 es
layout(location = 0) in vec2 position;
out vec2 vUv;

void main() {
	vUv = position * 0.5 + 0.5;
	gl_Position = vec4(position, 0.0, 1.0);
}
`;

// Two triangles covering the canvas.
const CORNERS = new Float32Array([-1, 1, 1, 1, -1, -1, 1, -1]);
const TRIANGLES = new Uint16Array([0, 2, 1, 2, 3, 1]);

// A driver that never reports completion must not keep the page asking for ever.
const COMPILE_POLL_MS = 10_000;

// The main volume and its six satellites, as x, y and radius.
const DROP_COUNT = 7;
// Each satellite has its own curvature, tilt and wave phase. The shader
// fades these traits away as the droplets rejoin the main volume.
const DROP_TRAITS = new Float32Array(
	[
		[1, 1, 0, 0],
		[0.93, 1.08, 0.35, 1.1],
		[1.08, 0.94, -0.6, 2.7],
		[0.98, 1.05, 0.9, 4.2],
		[1.06, 0.96, 0.2, 5.8],
		[0.94, 1.07, -0.85, 7.4],
		[1.04, 0.97, 1.2, 9.1],
	].flat(),
);

// Kept behind a mobile-only dynamic import. Navigation remains ordinary DOM
// controls if WebGL is unavailable, the shader fails, or the context is lost.
export function createWaterSurface(
	canvas: HTMLCanvasElement,
	size: number,
	invalidate: () => void,
): WaterSurface | null {
	const pixels = Math.floor(size * Math.min(window.devicePixelRatio, 1.5));
	canvas.width = pixels;
	canvas.height = pixels;
	const context = canvas.getContext("webgl2", {
		alpha: true,
		antialias: true,
		powerPreference: "low-power",
	});
	if (!context) return null;
	const gl = context;

	const drops = new Float32Array(DROP_COUNT * 3);
	let uniforms: ReturnType<typeof prepare> | null = null;
	let compilationFrame = 0;

	function compile() {
		cancelAnimationFrame(compilationFrame);
		// Enabled again for every context, and before queuing any shader work.
		const parallel = gl.getExtension("KHR_parallel_shader_compile");
		const program = gl.createProgram();
		for (const [type, source] of [
			[gl.VERTEX_SHADER, vertexShader],
			[gl.FRAGMENT_SHADER, fragmentShader],
		] as const) {
			const shader = gl.createShader(type);
			// The context is lost already; restoring it starts over.
			if (!shader) return;
			gl.shaderSource(shader, source);
			gl.compileShader(shader);
			gl.attachShader(program, shader);
			gl.deleteShader(shader);
		}
		gl.linkProgram(program);

		// Asking for the result too early would stall the opening menu.
		const giveUpAt = performance.now() + COMPILE_POLL_MS;
		function finish() {
			if (gl.isContextLost()) return;
			if (
				parallel &&
				performance.now() < giveUpAt &&
				!gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR)
			) {
				compilationFrame = requestAnimationFrame(finish);
				return;
			}
			if (gl.getProgramParameter(program, gl.LINK_STATUS)) {
				uniforms = prepare(program);
				invalidate();
			} else if (!gl.isContextLost()) {
				console.warn("Water navigation shader unavailable; using accessible fallback.");
			}
		}
		compilationFrame = requestAnimationFrame(finish);
	}

	function prepare(program: WebGLProgram) {
		// biome-ignore lint/correctness/useHookAtTopLevel: WebGL call, not a React hook
		gl.useProgram(program);
		gl.viewport(0, 0, pixels, pixels);
		gl.enable(gl.BLEND);
		gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
		gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
		gl.bufferData(gl.ARRAY_BUFFER, CORNERS, gl.STATIC_DRAW);
		gl.enableVertexAttribArray(0);
		gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
		gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
		gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, TRIANGLES, gl.STATIC_DRAW);

		const at = (name: string) => gl.getUniformLocation(program, name);
		gl.uniform2f(at("uSize"), size, size);
		gl.uniform4fv(at("uDropTraits"), DROP_TRAITS);
		return {
			drops: at("uDrops"),
			velocity: at("uVelocity"),
			compression: at("uCompression"),
			walls: at("uWalls"),
			open: at("uOpen"),
			time: at("uTime"),
			agitation: at("uAgitation"),
			ambientRipple: at("uAmbientRipple"),
			dark: at("uDark"),
			warmth: at("uWarmth"),
		};
	}

	function contextLost(event: Event) {
		event.preventDefault();
		uniforms = null;
		invalidate();
	}
	canvas.addEventListener("webglcontextlost", contextLost);
	canvas.addEventListener("webglcontextrestored", compile);
	compile();

	return {
		draw(frame) {
			if (!uniforms || gl.isContextLost()) return false;
			// The main volume stays at the origin; only its radius changes.
			drops[2] = DOCK_RADIUS - frame.open * 11;
			for (let i = 0; i < frame.drops.length; i++) {
				const drop = (i + 1) * 3;
				drops[drop] = frame.drops[i].x - frame.center.x;
				drops[drop + 1] = frame.center.y - frame.drops[i].y;
				drops[drop + 2] = 8 + (BUBBLE_RADIUS - 8) * frame.open;
			}
			gl.uniform3fv(uniforms.drops, drops);
			gl.uniform2f(uniforms.velocity, frame.velocity.x, -frame.velocity.y);
			gl.uniform2f(uniforms.compression, frame.compression.x, frame.compression.y);
			gl.uniform4f(
				uniforms.walls,
				2 - frame.center.x,
				frame.viewport.width - frame.center.x - 2,
				frame.center.y - frame.viewport.height + 2,
				frame.center.y - 2,
			);
			gl.uniform1f(uniforms.open, frame.open);
			gl.uniform1f(uniforms.time, frame.time);
			gl.uniform1f(uniforms.agitation, frame.agitation);
			gl.uniform1f(uniforms.ambientRipple, frame.ambientRipple);
			gl.uniform1f(uniforms.dark, frame.dark ? 1 : 0);
			gl.uniform1f(uniforms.warmth, frame.warmth);
			gl.clear(gl.COLOR_BUFFER_BIT);
			gl.drawElements(gl.TRIANGLES, TRIANGLES.length, gl.UNSIGNED_SHORT, 0);
			return true;
		},
		dispose() {
			cancelAnimationFrame(compilationFrame);
			canvas.removeEventListener("webglcontextlost", contextLost);
			canvas.removeEventListener("webglcontextrestored", compile);
			// Frees the program and buffers with it.
			gl.getExtension("WEBGL_lose_context")?.loseContext();
		},
	};
}
