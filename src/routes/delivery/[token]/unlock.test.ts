import { ConvexError } from "convex/values";
import { beforeEach, expect, it, vi } from "vitest";
import { actions } from "./+page.server";

const action = vi.hoisted(() => vi.fn());
vi.mock("$lib/server/convexClient", () => ({ getConvex: () => ({ action }) }));

const cookies = { set: vi.fn() };
function unlock(password: string) {
	const body = new FormData();
	body.set("password", password);
	const event = {
		request: new Request("https://studio.example/delivery/link?/unlock", { method: "POST", body }),
		params: { token: "link" },
		cookies,
	};
	return actions.unlock(event as unknown as Parameters<typeof actions.unlock>[0]);
}

beforeEach(() => {
	action.mockReset();
	cookies.set.mockReset();
});

it("opens the gallery with the correct password", async () => {
	action.mockResolvedValue({ accessGrant: "grant", expiresAt: Date.now() + 60_000 });
	await expect(unlock("synthetic-pass")).rejects.toMatchObject({
		status: 303,
		location: "/delivery/link",
	});
	expect(cookies.set).toHaveBeenCalledWith(
		"gallery_access",
		"grant",
		expect.objectContaining({ path: "/delivery/link", httpOnly: true }),
	);
});

it.each([
	["Invalid gallery link or password.", "That password is not correct."],
	[
		"Too many attempts. Please wait 15 minutes and try again.",
		"Too many attempts. Please wait 15 minutes and try again.",
	],
])("says why a password was refused: %s", async (reason, message) => {
	action.mockRejectedValue(new ConvexError(reason));
	await expect(unlock("synthetic-pass")).resolves.toMatchObject({ status: 401, data: { message } });
	expect(cookies.set).not.toHaveBeenCalled();
});

it("does not blame the password when it could not be checked", async () => {
	vi.spyOn(console, "error").mockImplementation(() => {});
	action.mockRejectedValue(new Error("[Request ID: 1] Server Error"));
	await expect(unlock("synthetic-pass")).resolves.toMatchObject({
		status: 503,
		data: { message: "We couldn't check the password. Please try again." },
	});
});
