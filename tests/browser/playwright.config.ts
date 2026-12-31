import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
	testDir: ".",
	testMatch: "*.spec.ts",
	fullyParallel: true,
	workers: 2,
	// Generous on purpose: passing tests never wait for these, and a busy machine must not fail them.
	timeout: 60_000,
	expect: { timeout: 15_000 },
	use: { baseURL: "http://127.0.0.1:5196", trace: "retain-on-failure" },
	webServer: {
		// One bundle per run: the dev server answered every page load with about 180 separate files.
		command: ["build --mode development", "preview"]
			.map((task) => `node node_modules/vite/bin/vite.js ${task} --config tests/browser/vite.config.ts`)
			.join(" && "),
		// Keep Svelte's development checks, such as the duplicate-key error.
		env: { NODE_ENV: "development" },
		cwd: fileURLToPath(new URL("../..", import.meta.url)),
		url: "http://127.0.0.1:5196",
		reuseExistingServer: false,
		timeout: 120_000,
	},
	projects: [
		{ name: "desktop", use: { ...devices["Desktop Chrome"] } },
		{
			name: "firefox-desktop",
			testMatch: ["magnetic-images.spec.ts", "delivery-modality.spec.ts", "platform-release-status.spec.ts", "commerce-intake.spec.ts", "delivery-touch-buttons.spec.ts", "delivery-photo-retry.spec.ts", "delivery-keep-place.spec.ts"],
			use: {
				...devices["Desktop Firefox"],
				launchOptions: {
					// Headless Linux can report no mouse; exercise the desktop hover path.
					firefoxUserPrefs: { "ui.primaryPointerCapabilities": 6, "ui.allPointerCapabilities": 6 },
				},
			},
		},
		// webkit-mobile runs every test at phone size. Only tests that also depend on Chromium's
		// touch, size or rendering repeat here; tests of plain data and markup need one engine.
		{ name: "mobile", grep: /@phone-chrome/, use: { ...devices["Pixel 7"] } },
		// WebKit draws in software here. At the phone's triple density the floating navigation got
		// less than one frame a second, too slow to finish opening. "mobile" still uses a dense screen.
		{ name: "webkit-mobile", grepInvert: /@desktop-only/, use: { ...devices["iPhone 13"], deviceScaleFactor: 1 } },
	],
});
