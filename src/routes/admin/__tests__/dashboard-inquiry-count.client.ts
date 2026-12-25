import type { TenantAdminServerSession } from "@jessepomeroy/admin";
import { getFunctionName } from "convex/server";
import { flushSync, mount, unmount } from "svelte";
import { SvelteMap } from "svelte/reactivity";
import { afterEach, describe, expect, it, vi } from "vitest";
import DashboardRoute from "../+page.svelte";

type DashboardProps = { data: { newInquiryCount?: number } };
const boundary = vi.hoisted(() => ({
	useQuery: vi.fn(),
	dashboard: undefined as DashboardProps | undefined,
}));

vi.mock("$lib/config/site", () => ({ SITE_DOMAIN: "angelsrest.online" }));
vi.mock("convex-svelte", () => ({ useQuery: boundary.useQuery }));
vi.mock("@jessepomeroy/admin/pages/DashboardPage", () => ({
	default: (_anchor: unknown, props: DashboardProps) => {
		boundary.dashboard = props;
	},
}));

const member = { email: "member@example.test", tier: "full", isCreator: false } as const;
const server = new SvelteMap<string, number>();
let component: ReturnType<typeof mount> | undefined;

/** Opens the dashboard and returns what it asks the server to count. */
function open(adminSession: TenantAdminServerSession) {
	boundary.useQuery.mockReturnValue({
		get data() {
			return server.get("count");
		},
	});
	component = mount(DashboardRoute, {
		target: document.body,
		props: { data: { adminSession } as never },
	});
	flushSync();
	const [query, args] = boundary.useQuery.mock.calls[0];
	expect(getFunctionName(query)).toBe("inquiries:countNew");
	return args();
}

afterEach(async () => {
	if (component) await unmount(component);
	server.clear();
	vi.clearAllMocks();
});

describe("dashboard inquiry count", () => {
	it("passes no number until the count is known, then follows it", () => {
		expect(open({ status: "authorized", ...member })).toEqual({ siteUrl: "angelsrest.online" });
		expect(boundary.dashboard?.data.newInquiryCount).toBeUndefined();
		server.set("count", 4);
		expect(boundary.dashboard?.data.newInquiryCount).toBe(4);
	});

	it("keeps the same data object, so a new count does not reload the dashboard", () => {
		open({ status: "authorized", ...member });
		const before = boundary.dashboard?.data;
		server.set("count", 4);
		flushSync();
		expect(boundary.dashboard?.data).toBe(before);
	});

	it("reads the count when inquiries is among the enabled features", () => {
		expect(open({ status: "authorized", ...member, enabledFeatures: ["inquiries"] })).toEqual({
			siteUrl: "angelsrest.online",
		});
	});

	it("does not read inquiries when the site has not enabled them", () => {
		expect(open({ status: "authorized", ...member, enabledFeatures: ["crm"] })).toBe("skip");
	});

	it("does not read inquiries without authorization", () => {
		expect(open({ status: "unauthorized", email: member.email })).toBe("skip");
	});
});
