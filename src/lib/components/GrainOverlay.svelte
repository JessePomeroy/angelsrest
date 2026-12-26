<!--
  WebGL Film Grain Overlay

  Per-pixel noise via a fragment shader — no tiling, no textures,
  no SVG filters. Renders with capped device-pixel scaling and updates at ~8fps
  for authentic film grain cadence with minimal GPU cost.

  A worker draws it where the browser allows, so the cadence costs the main
  thread nothing. Otherwise the same renderer runs on the page.
-->

<script lang="ts">
import { onMount, tick } from "svelte";
import { startCanvasWorker } from "./canvasWorker";
import type { GrainMessage } from "./grain/grain.worker";
import { createGrainRenderer, type GrainRenderer } from "./grain/renderer";

let canvas = $state<HTMLCanvasElement>();
let canvasKey = $state(0);

onMount(() => {
	if (!canvas) return;
	const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
	let renderer: GrainRenderer | null = null;
	let disposed = false;

	function resize() {
		const dpr = Math.min(window.devicePixelRatio, 2);
		renderer?.resize(Math.round(window.innerWidth * dpr), Math.round(window.innerHeight * dpr));
	}
	function syncMotion() {
		renderer?.run(!motion.matches && !document.hidden);
	}
	function start(next: GrainRenderer | null) {
		renderer = next;
		resize();
		syncMotion();
	}
	// The first canvas may belong to a worker, so the page draws on a new one.
	async function drawOnPage() {
		renderer = null;
		canvasKey++;
		await tick();
		if (!disposed && canvas) start(createGrainRenderer(canvas));
	}

	const worker = startCanvasWorker(
		canvas,
		() => new Worker(new URL("./grain/grain.worker.ts", import.meta.url), { type: "module" }),
		drawOnPage,
	);
	if (worker) {
		const post = (message: GrainMessage) => worker.postMessage(message);
		start({
			resize: (width, height) => post({ width, height }),
			run: (active) => post({ active }),
			dispose: () => worker.terminate(),
		});
	} else void drawOnPage();
	window.addEventListener("resize", resize, { passive: true });
	motion.addEventListener("change", syncMotion);
	document.addEventListener("visibilitychange", syncMotion);
	return () => {
		disposed = true;
		window.removeEventListener("resize", resize);
		motion.removeEventListener("change", syncMotion);
		document.removeEventListener("visibilitychange", syncMotion);
		renderer?.dispose();
	};
});
</script>

{#key canvasKey}
	<canvas
		bind:this={canvas}
		class="grain-canvas"
		aria-hidden="true"
	></canvas>
{/key}

<style>
	.grain-canvas {
		position: fixed;
		inset: 0;
		width: 100%;
		height: 100%;
		pointer-events: none;
		z-index: 1;
		opacity: var(--grain-opacity, 0.14);
		mix-blend-mode: var(--grain-blend, overlay);
	}
</style>
