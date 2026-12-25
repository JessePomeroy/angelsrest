import {
	ACESFilmicToneMapping,
	Mesh,
	OrthographicCamera,
	PlaneGeometry,
	Scene,
	ShaderMaterial,
	Vector2,
	Vector3,
	Vector4,
	WebGLRenderer,
} from "three";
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

/** Everything needed to repeat a frame outside three.js. Structured-cloneable. */
export interface WaterScene {
	size: number;
	vertexShader: string;
	fragmentShader: string;
	uniforms: Record<string, { length: number; values: number[] }>;
}

export interface WaterSurface {
	draw(frame: SurfaceFrame): boolean;
	/** The last drawn frame, with the exact shaders three.js compiled for it. */
	scene(): WaterScene | null;
	dispose(): void;
}

// Kept behind a mobile-only dynamic import. Navigation remains ordinary DOM
// controls if WebGL is unavailable, the shader fails, or the context is lost.
export function createWaterSurface(
	canvas: HTMLCanvasElement,
	size: number,
	invalidate: () => void,
): WaterSurface | null {
	const context = canvas.getContext("webgl2", {
		alpha: true,
		antialias: true,
		powerPreference: "low-power",
	});
	if (!context) return null;

	const renderer = new WebGLRenderer({ canvas, context, alpha: true });
	renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
	renderer.setSize(size, size, false);
	renderer.setClearColor(0x000000, 0);
	renderer.toneMapping = ACESFilmicToneMapping;
	let shaderFailed = false;
	renderer.debug.onShaderError = () => {
		shaderFailed = true;
		console.warn("Water navigation shader unavailable; using accessible fallback.");
	};

	const uniforms = {
		uSize: { value: new Vector2(size, size) },
		uDrops: { value: Array.from({ length: 7 }, () => new Vector3()) },
		// Each satellite has its own curvature, tilt and wave phase. The shader
		// fades these traits away as the droplets rejoin the main volume.
		uDropTraits: {
			value: [
				new Vector4(1, 1, 0, 0),
				new Vector4(0.93, 1.08, 0.35, 1.1),
				new Vector4(1.08, 0.94, -0.6, 2.7),
				new Vector4(0.98, 1.05, 0.9, 4.2),
				new Vector4(1.06, 0.96, 0.2, 5.8),
				new Vector4(0.94, 1.07, -0.85, 7.4),
				new Vector4(1.04, 0.97, 1.2, 9.1),
			],
		},
		uVelocity: { value: new Vector2() },
		uCompression: { value: new Vector2() },
		uWalls: { value: new Vector4() },
		uOpen: { value: 0 },
		uTime: { value: 0 },
		uAgitation: { value: 0 },
		uAmbientRipple: { value: 0 },
		uDark: { value: 0 },
		uWarmth: { value: 0 },
	};
	const material = new ShaderMaterial({
		uniforms,
		vertexShader: `
			varying vec2 vUv;
			void main() {
				vUv = uv;
				gl_Position = vec4(position.xy, 0.0, 1.0);
			}
		`,
		fragmentShader,
		transparent: true,
		depthTest: false,
		depthWrite: false,
	});
	const geometry = new PlaneGeometry(2, 2);
	const scene = new Scene();
	scene.add(new Mesh(geometry, material));
	const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
	// Read the compiled sources before the first draw: three.js then deletes the
	// shader objects, and WebKit refuses to read a deleted one.
	renderer.compile(scene, camera);
	const program = renderer.info.programs?.[0];
	const compiledVertex = program && context.getShaderSource(program.vertexShader);
	const compiledFragment = program && context.getShaderSource(program.fragmentShader);

	function contextLost(event: Event) {
		event.preventDefault();
		invalidate();
	}
	function contextRestored() {
		shaderFailed = false;
		invalidate();
	}
	canvas.addEventListener("webglcontextlost", contextLost);
	canvas.addEventListener("webglcontextrestored", contextRestored);

	return {
		draw(frame) {
			if (context.isContextLost() || shaderFailed) return false;
			uniforms.uDrops.value[0].set(0, 0, DOCK_RADIUS - frame.open * 11);
			for (let i = 0; i < frame.drops.length; i++) {
				const drop = frame.drops[i];
				uniforms.uDrops.value[i + 1].set(
					drop.x - frame.center.x,
					frame.center.y - drop.y,
					8 + (BUBBLE_RADIUS - 8) * frame.open,
				);
			}
			uniforms.uVelocity.value.set(frame.velocity.x, -frame.velocity.y);
			uniforms.uCompression.value.set(frame.compression.x, frame.compression.y);
			uniforms.uWalls.value.set(
				2 - frame.center.x,
				frame.viewport.width - frame.center.x - 2,
				frame.center.y - frame.viewport.height + 2,
				frame.center.y - 2,
			);
			uniforms.uOpen.value = frame.open;
			uniforms.uTime.value = frame.time;
			uniforms.uAgitation.value = frame.agitation;
			uniforms.uAmbientRipple.value = frame.ambientRipple;
			uniforms.uDark.value = frame.dark ? 1 : 0;
			uniforms.uWarmth.value = frame.warmth;
			renderer.render(scene, camera);
			return !shaderFailed;
		},
		scene() {
			if (!compiledVertex || !compiledFragment) return null;
			const scene: WaterScene = {
				size: canvas.width,
				vertexShader: compiledVertex,
				fragmentShader: compiledFragment,
				uniforms: { toneMappingExposure: { length: 1, values: [renderer.toneMappingExposure] } },
			};
			for (const [name, { value }] of Object.entries(uniforms)) {
				const parts = (Array.isArray(value) ? value : [value]).map((part) =>
					typeof part === "number" ? [part] : part.toArray(),
				);
				scene.uniforms[name] = { length: parts[0].length, values: parts.flat() };
			}
			return scene;
		},
		dispose() {
			canvas.removeEventListener("webglcontextlost", contextLost);
			canvas.removeEventListener("webglcontextrestored", contextRestored);
			geometry.dispose();
			material.dispose();
			renderer.dispose();
			renderer.forceContextLoss();
		},
	};
}
