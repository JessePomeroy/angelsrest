import type { WaterScene } from "./surface";

function link(gl: WebGL2RenderingContext, { size, vertexShader, fragmentShader }: WaterScene) {
	const program = gl.createProgram();
	for (const [type, source] of [
		[gl.VERTEX_SHADER, vertexShader],
		[gl.FRAGMENT_SHADER, fragmentShader],
	] as const) {
		const shader = gl.createShader(type);
		if (!shader) throw new Error("The resting water has no shader");
		gl.shaderSource(shader, source);
		gl.compileShader(shader);
		gl.attachShader(program, shader);
	}
	gl.linkProgram(program);
	if (!gl.getProgramParameter(program, gl.LINK_STATUS))
		throw new Error("The resting water shader failed to link");
	// biome-ignore lint/correctness/useHookAtTopLevel: WebGL call, not a React hook
	gl.useProgram(program);
	gl.canvas.width = size;
	gl.canvas.height = size;
	gl.viewport(0, 0, size, size);
	// One quad: clip-space position, then texture coordinate.
	const quad = [-1, -1, 0, 0, 0, 1, -1, 0, 1, 0, -1, 1, 0, 0, 1, 1, 1, 0, 1, 1];
	gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
	gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(quad), gl.STATIC_DRAW);
	for (const [name, length, offset] of [
		["position", 3, 0],
		["uv", 2, 12],
	] as const) {
		const location = gl.getAttribLocation(program, name);
		gl.enableVertexAttribArray(location);
		gl.vertexAttribPointer(location, length, gl.FLOAT, false, 20, offset);
	}
	// The blend three.js uses for a transparent material.
	gl.enable(gl.BLEND);
	gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
	return program;
}

/**
 * Repeats the page's last three.js frame, with only its clock moving on.
 * Throws when this canvas cannot show it; the page then keeps drawing.
 */
export function createRestingWater(canvas: OffscreenCanvas) {
	const gl = canvas.getContext("webgl2", {
		alpha: true,
		antialias: true,
		powerPreference: "low-power",
	});
	if (!gl) throw new Error("WebGL is unavailable in this worker");
	canvas.addEventListener("webglcontextlost", () => {
		throw new Error("The resting water lost its WebGL context");
	});
	let program: WebGLProgram | undefined;
	return {
		setScene(scene: WaterScene) {
			program ??= link(gl, scene);
			for (const [name, { length, values }] of Object.entries(scene.uniforms)) {
				const location = gl.getUniformLocation(program, name);
				if (length === 1) gl.uniform1fv(location, values);
				else if (length === 2) gl.uniform2fv(location, values);
				else if (length === 3) gl.uniform3fv(location, values);
				else gl.uniform4fv(location, values);
			}
		},
		draw(seconds: number) {
			if (!program) return;
			gl.uniform1f(gl.getUniformLocation(program, "uTime"), seconds);
			gl.clear(gl.COLOR_BUFFER_BIT);
			gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
		},
	};
}
