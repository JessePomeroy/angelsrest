import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";

const root = process.cwd();
const source = (path: string) => readFileSync(resolve(root, path), "utf8");

describe("accepted historical reservation closeout cleanup", () => {
	test("retains the historical closeout audit schema", () => {
		const schema = source("packages/crm-api/convex/schema.ts");
		expect(schema).toContain("checkoutSnapshotReservationCloseouts: defineTable({");
		expect(schema).toContain('.index("by_closeoutId", ["closeoutId"])');
	});
});
