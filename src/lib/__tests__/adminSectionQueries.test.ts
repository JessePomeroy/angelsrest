import type { ConvexClient } from "convex/browser";
import { type FunctionReference, getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "$convex/api";
import { HOLD_MS, holdSectionQueries, MAX_HELD } from "../adminSectionQueries";

type Live = {
	name: string;
	args: Record<string, unknown>;
	value?: unknown;
	error?: Error;
	callback: (value: unknown) => void;
	onError?: (error: Error) => void;
};

/** The parts of the Convex client that a hold touches, without a server. */
function fakeConvex() {
	const live = new Set<Live>();
	const connections = new Set<(state: { isWebSocketConnected: boolean }) => void>();
	const state = { connected: true, tokenEnds: Date.now() / 1000 + 3600 };
	const client = {
		name: "original",
		onUpdate(
			query: FunctionReference<"query">,
			args: Record<string, unknown>,
			callback: Live["callback"],
			onError?: Live["onError"],
		) {
			const subscription: Live = { name: getFunctionName(query), args, callback, onError };
			live.add(subscription);
			const unsubscribe = () => live.delete(subscription);
			return Object.assign(unsubscribe, {
				unsubscribe,
				getCurrentValue() {
					if (subscription.error) throw subscription.error;
					return subscription.value;
				},
			});
		},
		getAuth: () => ({ token: "synthetic", decoded: { exp: state.tokenEnds } }),
		connectionState: () => ({ isWebSocketConnected: state.connected }),
		subscribeToConnectionState(callback: (state: { isWebSocketConnected: boolean }) => void) {
			connections.add(callback);
			return () => connections.delete(callback);
		},
		query: vi.fn(function (this: unknown) {
			return this;
		}),
	};
	return {
		client: client as unknown as ConvexClient,
		connections,
		state,
		names: () => [...live].map((subscription) => subscription.name),
		answer(value: unknown) {
			for (const subscription of [...live]) {
				subscription.value = value;
				subscription.callback(value);
			}
		},
		fail() {
			for (const subscription of [...live]) {
				subscription.error = new Error("synthetic");
				subscription.onError?.(subscription.error);
			}
		},
		setConnected(isWebSocketConnected: boolean) {
			state.connected = isWebSocketConnected;
			for (const callback of [...connections]) callback({ isWebSocketConnected });
		},
	};
}

const siteUrl = "site.example";
const rows = ["row"];
const firstPage = { cursor: null, numItems: 2, id: 0 };
const pageOf = (length: number, isDone: boolean, pageStatus?: string) => ({
	page: Array.from({ length }, (_, index) => ({ _id: index })),
	isDone,
	pageStatus,
});

describe("holding the live queries of a section you left", () => {
	let server: ReturnType<typeof fakeConvex>;
	let sections: ReturnType<typeof holdSectionQueries>;
	let leaving: boolean;

	/** Opens a section, lets its query answer, and leaves for another section. */
	function visit(query: FunctionReference<"query">, args: object, value: unknown = rows) {
		leaving = false;
		const close = sections.client.onUpdate(query, args, () => {});
		server.answer(value);
		leaving = true;
		close();
	}

	beforeEach(() => {
		vi.useFakeTimers();
		leaving = false;
		server = fakeConvex();
		sections = holdSectionQueries(server.client, () => leaving);
	});
	afterEach(() => vi.useRealTimers());

	it("keeps the query live, and hands over to the section on return", () => {
		visit(api.crm.listClients, { siteUrl });
		expect(server.names()).toEqual(["crm:listClients"]);

		sections.client.onUpdate(api.crm.listClients, { siteUrl }, () => {});
		expect(server.names()).toEqual(["crm:listClients"]);
		vi.advanceTimersByTime(HOLD_MS);
		expect(server.names()).toEqual(["crm:listClients"]);
	});

	it("lets go after the time limit", () => {
		visit(api.crm.listClients, { siteUrl });
		vi.advanceTimersByTime(HOLD_MS - 1);
		expect(server.names()).toHaveLength(1);
		vi.advanceTimersByTime(1);
		expect(server.names()).toEqual([]);
	});

	it("lets go at the first change, not when told the same data again", () => {
		visit(api.crm.listClients, { siteUrl });
		server.answer(rows);
		expect(server.names()).toHaveLength(1);
		server.answer(["changed"]);
		expect(server.names()).toEqual([]);
	});

	it("lets go before the login token ends", () => {
		server.state.tokenEnds = Date.now() / 1000 + 60;
		visit(api.crm.listClients, { siteUrl });
		vi.advanceTimersByTime(30_000);
		expect(server.names()).toEqual([]);

		visit(api.crm.listClients, { siteUrl });
		expect(server.names()).toEqual([]);
	});

	it("drops the oldest query above the maximum", () => {
		for (let index = 0; index <= MAX_HELD; index += 1) {
			visit(api.crm.listClients, { siteUrl: `${index}.example` });
		}
		expect(server.names()).toHaveLength(MAX_HELD);
	});

	it.each([
		["a query outside the list", api.crm.scanClientsWithTags, { siteUrl }, ["row"]],
		["a filtered list", api.businessRecords.list, { siteUrl, status: "draft" }, ["row"]],
		["a search", api.businessRecords.list, { siteUrl, search: "a" }, ["row"]],
		[
			"a second page",
			api.inquiries.listPaginated,
			{ siteUrl, paginationOpts: { ...firstPage, cursor: "next" } },
			pageOf(2, false),
		],
	])("does not hold %s", (_name, query, args, value) => {
		visit(query as FunctionReference<"query">, args, value);
		expect(server.names()).toEqual([]);
	});

	it("does not hold a query that has not answered", () => {
		const close = sections.client.onUpdate(api.crm.listClients, { siteUrl }, () => {});
		leaving = true;
		close();
		expect(server.names()).toEqual([]);
	});

	it("does not hold a query that closes while its section stays open", () => {
		const close = sections.client.onUpdate(api.crm.listClients, { siteUrl }, () => {});
		server.answer(["row"]);
		close.unsubscribe();
		expect(server.names()).toEqual([]);
	});

	it.each([
		["a full page", pageOf(2, false), true],
		["the whole list", pageOf(1, true), true],
		["a full page that grew", pageOf(3, false), false],
		["a full page that lost a row", pageOf(1, false), false],
		["a whole list that outgrew one page", pageOf(3, true), false],
		["a page the server wants to split", pageOf(2, false, "SplitRequired"), false],
	])("reuses %s only if it equals a page loaded now", (_name, page, isHeld) => {
		visit(api.inquiries.listPaginated, { siteUrl, paginationOpts: firstPage }, page);
		expect(server.names()).toHaveLength(isHeld ? 1 : 0);
	});

	it("lets go of a query that fails, and never holds one that has failed", () => {
		visit(api.crm.listClients, { siteUrl });
		server.fail();
		expect(server.names()).toEqual([]);

		leaving = false;
		const close = sections.client.onUpdate(
			api.crm.listClients,
			{ siteUrl },
			() => {},
			() => {},
		);
		server.fail();
		leaving = true;
		close();
		expect(server.names()).toEqual([]);
	});

	it("lets go when the connection drops, and holds nothing while it is down", () => {
		visit(api.crm.listClients, { siteUrl });
		server.setConnected(false);
		expect(server.names()).toEqual([]);

		visit(api.crm.listClients, { siteUrl });
		expect(server.names()).toEqual([]);
	});

	it("lets go of everything at the end, and holds nothing afterwards", () => {
		visit(api.crm.listClients, { siteUrl });
		visit(api.crm.getStats, { siteUrl });
		sections.end();
		expect(server.names()).toEqual([]);
		expect(server.connections.size).toBe(0);

		visit(api.crm.listClients, { siteUrl });
		expect(server.names()).toEqual([]);
	});

	it("closes the query as usual when holding it fails", () => {
		server.client.getAuth = () => {
			throw new Error("synthetic");
		};
		visit(api.crm.listClients, { siteUrl });
		expect(server.names()).toEqual([]);
	});

	it("leaves every other client function alone", () => {
		expect(sections.client.query(api.crm.getStats, { siteUrl })).toBe(server.client);
	});
});
