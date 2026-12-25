import { beforeEach, describe, expect, it, vi } from "vitest";
import { load as loadInquiries } from "../inquiries/+page.server";

const { mockGetToken, mockCreateAuthenticatedClient, mockQuery } = vi.hoisted(() => ({
	mockGetToken: vi.fn(),
	mockCreateAuthenticatedClient: vi.fn(),
	mockQuery: vi.fn(),
}));

vi.mock("@mmailaender/convex-better-auth-svelte/sveltekit", () => ({
	getToken: mockGetToken,
}));

vi.mock("$lib/server/convexClient", () => ({
	createAuthenticatedConvexClient: mockCreateAuthenticatedClient,
}));

vi.mock("$convex/api", () => ({
	api: {
		inquiries: {
			countNew: "inquiries.countNew",
		},
	},
}));

vi.mock("$lib/config/site", () => ({
	SITE_DOMAIN: "angelsrest.online",
}));

function eventWithStatus(status: "authorized" | "unauthorized") {
	return {
		parent: async () => ({
			adminSession:
				status === "authorized"
					? { status, email: "creator@example.com", tier: "full", isCreator: true }
					: { status, email: "other@example.com" },
		}),
		cookies: {},
	};
}

describe("authenticated admin page loaders", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockCreateAuthenticatedClient.mockReturnValue({ query: mockQuery });
	});

	it("leaves inquiry reads to the authenticated paginated browser query", async () => {
		await expect(loadInquiries(eventWithStatus("authorized") as never)).resolves.toBeUndefined();
		expect(mockCreateAuthenticatedClient).not.toHaveBeenCalled();
	});
});
