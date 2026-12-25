import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import * as provisioning from "./clientAdminProvisioning";
import * as platform from "./platform";

/**
 * Convex loads a function's whole static import graph before running it. Better
 * Auth is about 800 KB, so one stray import of `./auth` slows every function in
 * the module. Bundle with the esbuild Convex deploys with and list what is reached.
 */
const convexRequire = createRequire(createRequire(import.meta.url).resolve("convex/server"));
const { build } = convexRequire("esbuild") as {
	build(options: Record<string, unknown>): Promise<{ metafile: { inputs: Record<string, unknown> } }>;
};

async function authModulesReachedBy(entry: string) {
	const { metafile } = await build({
		entryPoints: [fileURLToPath(new URL(entry, import.meta.url))],
		bundle: true,
		write: false,
		metafile: true,
		platform: "browser",
		format: "esm",
		target: "esnext",
		conditions: ["convex", "module"],
		external: ["node:async_hooks", "async_hooks"],
		tsconfigRaw: "{}",
		logLevel: "silent",
	});
	return Object.keys(metafile.inputs).filter((path) =>
		/(^|\/)convex\/auth\.ts$|node_modules\/(better-auth|@better-auth\/|@convex-dev\/better-auth)/.test(path));
}

describe("frequently called modules do not load Better Auth", () => {
	test("the check recognises a module that does load it", async () => {
		expect((await authModulesReachedBy("./auth.ts")).length).toBeGreaterThan(50);
	});

	test.each(["./platform.ts"])("%s", async (entry) => {
		expect(await authModulesReachedBy(entry)).toEqual([]);
	});
});

test("client login provisioning is reachable only from other Convex functions", () => {
	expect(Object.keys(provisioning)).toEqual(["provision"]);
	expect(provisioning.provision).toHaveProperty("isInternal", true);
	expect(provisioning.provision).not.toHaveProperty("isPublic");
	expect(platform.createClientWithAdmin).toHaveProperty("isPublic", true);
});
