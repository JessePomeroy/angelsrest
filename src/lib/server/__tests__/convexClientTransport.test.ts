import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { makeFunctionReference } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const publicEnv = vi.hoisted(() => ({ PUBLIC_CONVEX_URL: "" }));
vi.mock("$env/dynamic/public", () => ({ env: publicEnv }));

const save = makeFunctionReference<"mutation", { request: number }, number>("example:save");

let server: Server;
let received: { request: number; response: ServerResponse }[];

function answer({ request, response }: (typeof received)[number]) {
	response.setHeader("content-type", "application/json");
	response.end(JSON.stringify({ status: "success", value: request }));
}

beforeEach(async () => {
	vi.resetModules();
	received = [];
	server = createServer((incoming, response) => {
		let body = "";
		incoming.on("data", (chunk) => {
			body += chunk;
		});
		incoming.on("end", () => {
			received.push({ request: JSON.parse(body).args[0].request, response });
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	publicEnv.PUBLIC_CONVEX_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
	server.closeAllConnections();
	await new Promise((resolve) => server.close(resolve));
});

describe("shared Convex client transport", () => {
	it("sends the mutations of concurrent requests without waiting for each other", async () => {
		const { getConvex } = await import("$lib/server/convexClient");

		const results = Array.from({ length: 10 }, (_, request) =>
			getConvex().mutation(save, { request }),
		);

		await vi.waitFor(() => expect(received).toHaveLength(10));
		for (const call of received) answer(call);
		await expect(Promise.all(results)).resolves.toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
	});

	it("answers later mutations while an earlier one is stalled", async () => {
		const { getConvex } = await import("$lib/server/convexClient");

		const stalled = getConvex().mutation(save, { request: 0 });
		const settled = vi.fn();
		stalled.then(settled, settled);
		await vi.waitFor(() => expect(received).toHaveLength(1));

		const later = getConvex().mutation(save, { request: 1 });
		await vi.waitFor(() => expect(received).toHaveLength(2));
		answer(received[1]);

		await expect(later).resolves.toBe(1);
		expect(settled).not.toHaveBeenCalled();
		answer(received[0]);
		await expect(stalled).resolves.toBe(0);
	});
});
