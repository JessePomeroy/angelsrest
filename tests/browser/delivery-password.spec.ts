import { expect, type Page, test } from "@playwright/test";

const unlocked = { type: "redirect", status: 303, location: "/delivery/fixture-token" };

/** Answer each post in turn. "drop" ends the connection without an answer. */
async function openGate(page: Page, replies: Array<object | "drop">) {
	const passwords: string[] = [];
	await page.route("**/*", async (route) => {
		const request = route.request();
		if (new URL(request.url()).origin !== "http://127.0.0.1:5196") return route.abort();
		if (request.method() !== "POST") return route.continue();
		passwords.push(request.postData()?.match(/name="password"\r\n\r\n(.*)\r\n/)?.[1] ?? "");
		const reply = replies.shift();
		if (!reply || reply === "drop") return route.abort("internetdisconnected");
		// Long enough for a second click to land while the first is being checked.
		await new Promise((resolve) => setTimeout(resolve, 150));
		return route.fulfill({ json: reply });
	});
	await page.goto("/?fixture=delivery-password");
	return {
		passwords,
		field: page.getByLabel("gallery password"),
		open: page.getByRole("button", { name: /^open/ }),
		gallery: page.getByRole("button", { name: "View item 1 of 4", exact: true }),
	};
}

test("the correct gallery password opens the gallery, sending it once", async ({ page }) => {
	const gate = await openGate(page, [unlocked, unlocked]);
	await gate.field.fill("synthetic-pass");
	await gate.open.dblclick();
	await expect(gate.gallery).toBeVisible();
	expect(gate.passwords).toEqual(["synthetic-pass"]);
});

test("a refused gallery password can be corrected", async ({ page }) => {
	const message = "That password is not correct.";
	const gate = await openGate(page, [{ type: "failure", status: 401, data: { message } }, unlocked]);
	await gate.field.fill("synthetic-pas");
	await gate.open.click();
	await expect(page.getByRole("alert")).toHaveText(message);
	await gate.field.fill("synthetic-pass");
	await gate.field.press("Enter");
	await expect(gate.gallery).toBeVisible();
	expect(gate.passwords).toEqual(["synthetic-pas", "synthetic-pass"]);
});

test("a dropped connection keeps the typed gallery password", async ({ page }) => {
	const gate = await openGate(page, ["drop", unlocked]);
	await gate.field.fill("synthetic-pass");
	await gate.open.click();
	await expect(page.getByRole("alert")).toHaveText("We couldn't check the password. Please try again.");
	await expect(gate.field).toHaveValue("synthetic-pass");
	await gate.open.click();
	await expect(gate.gallery).toBeVisible();
});

test("a post the site refuses says so instead of doing nothing", async ({ page }) => {
	const refused = { message: "Cross-site POST form submissions are forbidden" };
	const gate = await openGate(page, [refused, unlocked]);
	await gate.field.fill("synthetic-pass");
	await gate.open.click();
	await expect(page.getByRole("alert")).toHaveText("We couldn't check the password. Please try again.");
	await gate.open.click();
	await expect(gate.gallery).toBeVisible();
});
