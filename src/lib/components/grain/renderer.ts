// Authentic film grain cadence: about 8 frames per second.
const FRAME_INTERVAL = 125;

export interface GrainRenderer {
	resize(width: number, height: number): void;
	run(active: boolean): void;
	dispose(): void;
}

/**
 * Compiles the grain without blocking and passes `onReady` a function that draws
 * one frame. Returns a function that releases it all, or null when that fails.
 */
function buildGrain(
	gl: WebGLRenderingContext,
	onReady: (draw: () => void) => void,
): (() => void) | null {
	const vs = gl.createShader(gl.VERTEX_SHADER);
	const fs = gl.createShader(gl.FRAGMENT_SHADER);
	const prog = gl.createProgram();
	const buf = gl.createBuffer();
	let compilationFrame: number | undefined;
	let released = false;
	function release() {
		if (released) return;
		released = true;
		if (compilationFrame !== undefined) cancelAnimationFrame(compilationFrame);
		// biome-ignore lint/correctness/useHookAtTopLevel: WebGL call, not a React hook
		gl.useProgram(null);
		gl.bindBuffer(gl.ARRAY_BUFFER, null);
		if (buf) gl.deleteBuffer(buf);
		if (prog) gl.deleteProgram(prog);
		if (vs) gl.deleteShader(vs);
		if (fs) gl.deleteShader(fs);
	}
	if (!vs || !fs || !prog || !buf) {
		release();
		return null;
	}
	// Enable parallel mode before queuing shader work; late activation can still stall.
	const parallel = gl.getExtension("KHR_parallel_shader_compile");
	gl.shaderSource(
		vs,
		`
		attribute vec2 p;
		void main() { gl_Position = vec4(p, 0, 1); }
	`,
	);
	gl.compileShader(vs);
	gl.shaderSource(
		fs,
		`
		precision highp float;
		uniform float seed;
		float hash(vec2 p) {
			vec3 p3 = fract(vec3(p.xyx) * 0.1031);
			p3 += dot(p3, p3.yzx + 33.33);
			return fract((p3.x + p3.y) * p3.z);
		}
		void main() {
			float n = hash(gl_FragCoord.xy + seed * 171.0);
			gl_FragColor = vec4(vec3(n), 1.0);
		}
	`,
	);
	gl.compileShader(fs);
	gl.attachShader(prog, vs);
	gl.attachShader(prog, fs);
	gl.linkProgram(prog);

	function initialize() {
		compilationFrame = undefined;
		if (released || !vs || !fs) return;
		// Shader status queries can stall the thread. Poll readiness first when supported.
		if (parallel && !gl.getProgramParameter(prog, parallel.COMPLETION_STATUS_KHR)) {
			compilationFrame = requestAnimationFrame(initialize);
			return;
		}
		if (
			!gl.getShaderParameter(vs, gl.COMPILE_STATUS) ||
			!gl.getShaderParameter(fs, gl.COMPILE_STATUS) ||
			!gl.getProgramParameter(prog, gl.LINK_STATUS)
		) {
			release();
			return;
		}
		// biome-ignore lint/correctness/useHookAtTopLevel: WebGL call, not a React hook
		gl.useProgram(prog);
		const seedLoc = gl.getUniformLocation(prog, "seed");
		gl.bindBuffer(gl.ARRAY_BUFFER, buf);
		gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
		const pLoc = gl.getAttribLocation(prog, "p");
		if (pLoc < 0) {
			release();
			return;
		}
		gl.enableVertexAttribArray(pLoc);
		gl.vertexAttribPointer(pLoc, 2, gl.FLOAT, false, 0, 0);
		onReady(() => {
			gl.uniform1f(seedLoc, Math.random() * 100);
			gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
		});
	}
	initialize();
	return release;
}

/** Draws the grain. Runs in the grain worker, or on the page where that is unavailable. */
export function createGrainRenderer(
	canvas: HTMLCanvasElement | OffscreenCanvas,
): GrainRenderer | null {
	const context = canvas.getContext("webgl", {
		alpha: true,
		premultipliedAlpha: false,
	}) as WebGLRenderingContext | null;
	if (!context) return null;
	const gl = context;
	let active = false;
	let size = { width: 0, height: 0 };
	let draw: (() => void) | null = null;
	let frame: ReturnType<typeof setTimeout> | undefined;

	function applySize() {
		if (!draw || !size.width) return;
		canvas.width = size.width;
		canvas.height = size.height;
		gl.viewport(0, 0, size.width, size.height);
		draw();
	}
	function render() {
		draw?.();
		frame = setTimeout(render, FRAME_INTERVAL);
	}
	function schedule() {
		if (frame !== undefined) clearTimeout(frame);
		frame = draw && active ? setTimeout(render, FRAME_INTERVAL) : undefined;
	}
	const build = () =>
		buildGrain(gl, (next) => {
			draw = next;
			applySize();
			schedule();
		});
	let release = build();
	if (!release) return null;

	// A phone may take the GPU away from a page in the background. Everything made
	// with the lost context is gone, so start over once it returns.
	const lost = (event: Event) => {
		event.preventDefault();
		release?.();
		draw = null;
		schedule();
	};
	const restored = () => {
		release = build();
	};
	canvas.addEventListener("webglcontextlost", lost);
	canvas.addEventListener("webglcontextrestored", restored);

	return {
		resize(width, height) {
			size = { width, height };
			applySize();
		},
		run(next) {
			active = next;
			schedule();
		},
		dispose() {
			canvas.removeEventListener("webglcontextlost", lost);
			canvas.removeEventListener("webglcontextrestored", restored);
			release?.();
			draw = null;
			schedule();
		},
	};
}
