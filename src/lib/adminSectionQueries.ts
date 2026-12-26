import type { ConvexClient } from "convex/browser";
import { getFunctionName } from "convex/server";
import { api } from "$convex/api";

/** How long the data of a section stays live after leaving it. */
export const HOLD_MS = 300_000;
/** Let go this long before the login token ends, while the server still answers. */
const TOKEN_MARGIN_MS = 30_000;
/** More than all sections use together, so only a mistake reaches it. */
export const MAX_HELD = 20;

/** The lists and totals a section waits for before it shows anything. */
const SECTION_QUERIES: ReadonlySet<string> = new Set(
	[
		api.businessRecords.list,
		api.contracts.listTemplates,
		api.crm.getStats,
		api.crm.listClients,
		api.emailTemplates.list,
		api.galleries.listBySitePaginated,
		api.inquiries.countNew,
		api.inquiries.listPaginated,
		api.invoices.getDashboardSummary,
		api.invoices.getNextNumber,
		api.kanban.listBoardConfigs,
		api.orders.getStatsForDay,
		api.quotes.getDashboardSummary,
		api.quotes.getNextNumber,
		api.quotes.listPresets,
	].map((query) => getFunctionName(query)),
);

type Args = Record<string, unknown> & {
	paginationOpts?: { cursor: string | null; numItems: number };
};

/** Identifies what a section asks for when it opens: no filter, no search, first page. */
function openingQueryKey(name: string, { siteUrl, kind, day, paginationOpts, ...rest }: Args = {}) {
	if (!SECTION_QUERIES.has(name) || Object.keys(rest).length > 0) return null;
	if (paginationOpts && paginationOpts.cursor !== null) return null;
	return JSON.stringify([name, siteUrl, kind, day, paginationOpts]);
}

/**
 * A live page keeps the end it had when it loaded, so rows added or deleted
 * while its section was open make it longer or shorter than a page loaded now.
 */
function matchesFreshLoad(value: unknown, { paginationOpts }: Args) {
	if (!paginationOpts) return true;
	const { page, isDone, pageStatus } = value as {
		page: unknown[];
		isDone: boolean;
		pageStatus?: string | null;
	};
	if (pageStatus) return false;
	return isDone ? page.length <= paginationOpts.numItems : page.length === paginationOpts.numItems;
}

/**
 * Wraps the Convex client for admin sections. A section normally drops its live
 * queries when you leave it and loads them again when you return. This keeps
 * them subscribed until something changes, so returning shows current data at
 * once when it is unchanged, and loads it as before when it is not.
 *
 * The Convex server still decides what each held query may read, and updates or
 * refuses it when the data, the account or its access changes. Everything except
 * `onUpdate` is the original client, so one-shot reads are never held.
 */
export function holdSectionQueries(client: ConvexClient, isLeavingSection: () => boolean) {
	const held = new Map<string, () => void>();
	let ended = false;

	function releaseAll() {
		for (const release of [...held.values()]) release();
	}

	const hold = (
		key: string,
		query: Parameters<ConvexClient["onUpdate"]>[0],
		args: Args,
		current: unknown,
	) => {
		// Convex notices an ended token only when a message is sent. Loading a section
		// sends one and reusing a held section does not, so never outlive the token.
		const tokenLeft = Number(client.getAuth()?.decoded.exp) * 1000 - Date.now() - TOKEN_MARGIN_MS;
		if (ended || !(tokenLeft > 0) || !client.connectionState().isWebSocketConnected) return;
		if (current === undefined || !matchesFreshLoad(current, args)) return;
		const stop = client.onUpdate(
			query,
			args,
			// The server sends a changed list in full, each time it changes. Let go at the
			// first change, so a hold never costs more than one list that nobody looks at.
			// The first call only repeats the current value.
			(value) => {
				if (value !== current) release();
			},
			// A failed query loads again on the next visit, which is how people retry.
			() => release(),
		);
		const timer = setTimeout(() => release(), Math.min(HOLD_MS, tokenLeft));
		function release() {
			clearTimeout(timer);
			if (held.get(key) === release) held.delete(key);
			stop();
		}
		held.get(key)?.();
		held.set(key, release);
		if (held.size > MAX_HELD) held.values().next().value?.();
	};

	const onUpdate: ConvexClient["onUpdate"] = (query, args, callback, onError) => {
		const subscription = client.onUpdate(query, args, callback, onError);
		const key = openingQueryKey(getFunctionName(query), args);
		if (key === null) return subscription;
		held.get(key)?.();
		const stop = () => {
			try {
				if (isLeavingSection()) hold(key, query, args, subscription.getCurrentValue());
			} catch {
				// The query had failed or could not be held. It loads again on return.
			}
			subscription();
		};
		return Object.assign(stop, subscription, { unsubscribe: stop });
	};

	const stopWatching = client.subscribeToConnectionState((connection) => {
		if (!connection.isWebSocketConnected) releaseAll();
	});

	return {
		client: new Proxy(client, {
			get(target, property) {
				if (property === "onUpdate") return onUpdate;
				const value = Reflect.get(target, property, target);
				return typeof value === "function" ? value.bind(target) : value;
			},
		}),
		releaseAll,
		end() {
			ended = true;
			stopWatching();
			releaseAll();
		},
	};
}
