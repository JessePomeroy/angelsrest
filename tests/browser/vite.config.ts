import { fileURLToPath } from "node:url";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { defineConfig } from "vite";

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

export default defineConfig({
	root: path("./fixtures"),
	// Keep real component styles while avoiding dev virtual-CSS cache misses for packed packages.
	plugins: [svelte({ configFile: false, compilerOptions: { css: "injected" } })],
	optimizeDeps: {
		// Lazy liquid-navigation activation must not reload the fixture mid-interaction.
		include: ["three"],
		exclude: ["@jessepomeroy/admin", "@jessepomeroy/admin/theme"],
	},
	resolve: {
		dedupe: ["svelte"],
		alias: {
			// Component fixtures stay offline; production E2E verifies the real font files.
			"./fonts.css": path("./fixtures/fonts.css"),
			$lib: path("../../src/lib"),
			"@vercel/analytics/sveltekit": path("./fixtures/analytics.ts"),
			"$app/stores": path("./fixtures/stores.ts"),
			"$app/environment": path("./fixtures/environment.ts"),
			"$app/forms": path("./fixtures/forms.ts"),
			"$app/state": path("./fixtures/state.svelte.ts"),
			"$app/navigation": path("./fixtures/navigation.ts"),
			"$env/static/public": path("./fixtures/environment.ts"),
			"convex-svelte": path("./fixtures/convex.ts"),
			"$convex/api": path("./fixtures/convex.ts"),
		},
	},
	build: {
		outDir: path("../../node_modules/.cache/browser-fixtures"),
		emptyOutDir: true,
		minify: false,
		reportCompressedSize: false,
		// A named chunk lets the reduced-motion test see whether the 3D library was requested.
		rollupOptions: { output: { manualChunks: { three: ["three"] } } },
	},
	preview: { host: "127.0.0.1", port: 5196, strictPort: true },
});
