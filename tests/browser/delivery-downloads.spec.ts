import { expect, type Page, test } from "@playwright/test";

declare global {
 interface Window {
  downloadFixture: { mode: "success" | "failure" | "stream" | "picker"; fetched: string[]; saved: string[]; aborted: number; streamCanceled: number; releasePicker?: () => void; forms: Record<string, string>[] };
 }
}

test.beforeEach(async ({ page }) => {
 await page.route("**/*", async route => {
  if (new URL(route.request().url()).origin === "http://127.0.0.1:5196") return route.continue();
  await route.abort();
  throw new Error(`Unexpected external request: ${route.request().url()}`);
 });
 await page.addInitScript(() => {
  const state = window.downloadFixture = { mode: "success", fetched: [], saved: [], aborted: 0, streamCanceled: 0, forms: [] } as Window["downloadFixture"];
  const directory = {
   async getFileHandle(name: string, options?: { create?: boolean }) {
    if (!options?.create) throw new DOMException("Missing", "NotFoundError");
    return { async createWritable() { return {
     async write() {}, async close() { state.saved.push(name); }, async abort() { state.aborted++; },
    }; } };
   },
  };
  Object.defineProperty(window, "showDirectoryPicker", { configurable: true, value: async () => {
   if (state.mode === "picker") await new Promise<void>(resolve => { state.releasePicker = resolve; });
   return directory;
  } });
  const originalFetch = window.fetch.bind(window);
  window.fetch = async (input, options) => {
   const url = String(input);
   if (!url.startsWith("/fixture-download/")) return originalFetch(input, options);
   state.fetched.push(url);
   if (state.mode === "failure") return new Response("failed", { status: 404 });
   if (state.mode === "stream") return new Response(new ReadableStream({ cancel() { state.streamCanceled++; } }));
   return new Response("fixture bytes");
  };
  HTMLFormElement.prototype.submit = function () {
   state.forms.push(Object.fromEntries([...new FormData(this)].map(([key, value]) => [key, String(value)])));
  };
 });
});

test("selected and favorite downloads preserve their targets and can retry failures", async ({ page }) => {
 await page.goto("/?fixture=delivery-downloads");
 await page.getByLabel("choose location", { exact: true }).check();
 await page.getByLabel("Select photo-3.jpg", { exact: true }).check();
 await page.getByRole("button", { name: "download selected (1)", exact: true }).click();
 await expect(page.getByRole("status")).toHaveText("saved 1 file.");
 expect(await page.evaluate(() => window.downloadFixture.saved)).toEqual(["photo-3.jpg"]);
 await page.getByRole("button", { name: "download favorites (2)", exact: true }).click();
 await expect(page.getByRole("status")).toHaveText("saved 2 files.");
 expect(await page.evaluate(() => window.downloadFixture.saved)).toEqual(["photo-3.jpg", "photo-1.jpg", "photo-2.jpg"]);
 await page.evaluate(() => { window.downloadFixture.mode = "failure"; });
 await page.getByRole("button", { name: "download all", exact: true }).click();
 await expect(page.getByText("Download failed. Please try again.", { exact: true })).toBeVisible();
 await page.getByRole("button", { name: "Dismiss notification" }).click();
 await page.evaluate(() => { window.downloadFixture.mode = "success"; });
 await page.getByRole("button", { name: "download all", exact: true }).click();
 await expect(page.getByRole("status")).toHaveText("saved 4 files.");
});

for (const action of ["cancel", "unmount"] as const) {
 test(`${action} aborts an active stream without saving or leaking UI work`, async ({ page }) => {
  await page.goto("/?fixture=delivery-downloads");
  await page.evaluate(() => { window.downloadFixture.mode = "stream"; });
  await page.getByLabel("choose location", { exact: true }).check();
  await page.getByRole("button", { name: "download all", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.downloadFixture.fetched.length)).toBe(1);
  await page.getByRole("button", { name: action === "cancel" ? "cancel download" : "Unmount gallery", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.downloadFixture.aborted)).toBe(1);
  expect(await page.evaluate(() => window.downloadFixture.streamCanceled)).toBe(1);
  expect(await page.evaluate(() => window.downloadFixture.saved)).toEqual([]);
  if (action === "cancel") await expect(page.getByRole("status")).toHaveText("download canceled.");
  else {
   await expect(page.getByRole("status")).toHaveCount(0);
   await page.getByRole("button", { name: "Mount gallery", exact: true }).click();
   await expect(page.getByRole("button", { name: "download all", exact: true })).toBeEnabled();
   await expect(page.getByRole("status")).toHaveCount(0);
  }
 });
}

test("a picker resolving after unmount starts no fetch or save", async ({ page }) => {
 await page.goto("/?fixture=delivery-downloads");
 await page.evaluate(() => { window.downloadFixture.mode = "picker"; });
 await page.getByLabel("choose location", { exact: true }).check();
 await page.getByRole("button", { name: "download all", exact: true }).click();
 await expect.poll(() => page.evaluate(() => typeof window.downloadFixture.releasePicker)).toBe("function");
 await page.getByRole("button", { name: "Unmount gallery", exact: true }).click();
 await page.evaluate(async () => { window.downloadFixture.releasePicker?.(); await new Promise(resolve => setTimeout(resolve, 20)); });
 expect(await page.evaluate(() => window.downloadFixture.fetched)).toEqual([]);
 expect(await page.evaluate(() => window.downloadFixture.saved)).toEqual([]);
 await expect(page.getByRole("status")).toHaveCount(0);
});

test("choosing a folder for a gallery too large for one ZIP saves its photos without preparing a ZIP", async ({ page }) => {
 await page.goto("/?fixture=delivery-downloads&large");
 await page.evaluate(() => { window.downloadFixture.mode = "picker"; });
 await page.getByLabel("choose location", { exact: true }).check();
 await page.getByRole("button", { name: "download all", exact: true }).click();
 await expect(page.getByRole("status")).toHaveText("choose a folder for 4 files.");
 await page.evaluate(() => { window.downloadFixture.releasePicker?.(); });
 await expect(page.getByRole("status")).toHaveText("saved 4 files.");
 expect(await page.evaluate(() => window.downloadFixture.saved)).toEqual(["photo-1.jpg", "photo-2.jpg", "photo-3.jpg", "photo-4.jpg"]);
});

test("a folder save shows that it started, and says how far it got when it stops", async ({ page }) => {
 await page.goto("/?fixture=delivery-downloads&large");
 const answer = await page.evaluateHandle(() => {
  const answers: Array<(status: number) => void> = [];
  window.fetch = () => new Promise(resolve => { answers.push(status => resolve(new Response("fixture bytes", { status }))); });
  return answers;
 });
 await page.getByLabel("choose location", { exact: true }).check();
 await page.getByRole("button", { name: "download all", exact: true }).click();
 await expect(page.getByRole("status")).toHaveText("saving 0/4 — photo-1.jpg");
 await answer.evaluate(answers => answers[0](200));
 await expect(page.getByRole("status")).toHaveText("saving 1/4 — photo-1.jpg");
 await answer.evaluate(answers => { for (const reply of answers.slice(1)) reply(404); });
 await expect(page.getByText("Saved 1 of 4 files. Choose the same folder to download the rest.", { exact: true })).toBeVisible();
});

test("a browser without folder saving still gets one prepared ZIP for a large gallery", async ({ page }) => {
 await page.route("**/download/zip/prepare**", route => route.fulfill({ contentType: "application/json", body: JSON.stringify({ status: "queued", requestId: "fixture-request", imageCount: 4, totalBytes: 4 * 1024 ** 3, archiveBytes: 0, processedBytes: 0 }) }));
 await page.addInitScript(() => { for (const picker of ["showDirectoryPicker", "showSaveFilePicker"]) Object.defineProperty(window, picker, { configurable: true, value: undefined }); });
 await page.goto("/?fixture=delivery-downloads&large");
 await expect(page.getByLabel("choose location", { exact: true })).toBeDisabled();
 await page.getByRole("button", { name: "download all", exact: true }).click();
 await expect(page.getByRole("status")).toHaveText("queued ZIP build...");
 expect(await page.evaluate(() => window.downloadFixture.fetched)).toEqual([]);
});

test("small ZIP posts the existing capability fields and removes its form on unmount", async ({ page }) => {
 await page.goto("/?fixture=delivery-downloads");
 await page.getByRole("button", { name: "download favorites (2)", exact: true }).click();
 expect(await page.evaluate(() => window.downloadFixture.forms)).toEqual([{
  token: "fixture-token", accessGrant: "fixture-grant", galleryName: "Fixture delivery gallery-favorites", imageKeys: '["fixture-0.jpg","fixture-1.jpg"]',
 }]);
 await expect(page.locator('form[action$="/download/zip"]')).toHaveCount(1);
 await page.getByRole("button", { name: "Unmount gallery", exact: true }).click();
 await expect(page.locator('form[action$="/download/zip"]')).toHaveCount(0);
});

test("unmount cancels a prepared ZIP with the original capability and stops polling", async ({ page }) => {
 const requests: Array<{ method: string; path: string; query: string; body: unknown }> = [];
 await page.route("**/download/zip/prepare**", async route => {
  const request = route.request();
  const url = new URL(request.url());
  requests.push({ method: request.method(), path: url.pathname, query: url.search, body: request.postDataJSON() });
  await route.fulfill({ contentType: "application/json", body: JSON.stringify({ status: url.pathname.endsWith("/cancel") ? "canceled" : "queued", requestId: "fixture-request", imageCount: 4, totalBytes: 4 * 1024 ** 3, archiveBytes: 0, processedBytes: 0 }) });
 });
 await page.goto("/?fixture=delivery-downloads&large");
 await page.getByRole("button", { name: "download all", exact: true }).click();
 await expect(page.getByRole("status")).toHaveText("queued ZIP build...");
 await page.getByRole("button", { name: "Unmount gallery", exact: true }).click();
 await expect.poll(() => requests.length).toBe(2);
 expect(requests[0].body).toMatchObject({ token: "fixture-token", accessGrant: "fixture-grant", imageKeys: ["fixture-0.jpg", "fixture-1.jpg", "fixture-2.jpg", "fixture-3.jpg"] });
 expect(requests[1]).toMatchObject({ method: "POST", path: "/download/zip/prepare/fixture-request/cancel", query: "?token=fixture-token&accessGrant=fixture-grant" });
 await page.clock.install();
 await page.clock.fastForward(6000);
 expect(requests).toHaveLength(2);
 await expect(page.getByRole("status")).toHaveCount(0);
});

test("a prepared ZIP survives failed status checks and downloads once it is ready", async ({ page }) => {
 const requests: string[] = [];
 const status = (state: string) => ({ contentType: "application/json", body: JSON.stringify({ status: state, requestId: "fixture-request", imageCount: 4, totalBytes: 4 * 1024 ** 3, archiveBytes: 0, processedBytes: 0, ...(state === "ready" ? { archiveDownloadPath: "/download/zip/prepare/fixture-request/archive" } : {}) }) });
 await page.route("**/download/zip/prepare**", async route => {
  const path = new URL(route.request().url()).pathname;
  requests.push(path.endsWith("/archive") ? "archive" : path.endsWith("/prepare") ? "prepare" : "check");
  if (path.endsWith("/archive")) return route.fulfill({ headers: { "Content-Disposition": "attachment" }, contentType: "application/zip", body: "fixture" });
  const check = requests.filter(name => name === "check").length;
  if (check === 1) return route.abort("connectionreset");
  if (check === 2) return route.fulfill({ status: 503, contentType: "text/plain", body: "Service unavailable" });
  return route.fulfill(status(check === 3 ? "ready" : "building"));
 });
 await page.clock.install();
 await page.goto("/?fixture=delivery-downloads&large");
 const download = page.waitForEvent("download");
 await page.getByRole("button", { name: "download all", exact: true }).click();
 for (const checks of [1, 2, 3]) {
  await expect(async () => {
   await page.clock.runFor(1000);
   expect(requests.filter(name => name === "check").length).toBeGreaterThanOrEqual(checks);
  }).toPass();
 }
 await download;
 expect(requests.filter(name => name === "prepare")).toHaveLength(1);
 await expect(page.getByText("Download failed. Please try again.")).toHaveCount(0);
});

test("paged galleries resolve selection before requesting a save-location click", async ({ page }) => {
 await page.goto("/?fixture=delivery-downloads&count=55&paged");
 await page.evaluate(() => {
  const original = window.fetch.bind(window);
  window.fetch = async (input, options) => String(input).includes("/image/") ? new Response("fixture bytes") : original(input, options);
 });
 await page.getByLabel("choose location", { exact: true }).check();
 await page.getByRole("button", { name: "download all", exact: true }).click();
 const ready = page.getByRole("button", { name: "Choose save location (55 files)", exact: true });
 await expect(ready).toBeVisible();
 expect(await page.evaluate(() => window.downloadFixture.saved)).toEqual([]);
 await ready.click();
 await expect(page.getByRole("status")).toHaveText("saved 55 files.");
 expect(await page.evaluate(() => window.downloadFixture.saved.length)).toBe(55);
 await expect(page.locator(".grid-cell")).toHaveCount(48);
});

const pageRequests = (page: Page) => page.evaluate(() => Reflect.get(window, "galleryPageRequests").length);
const submittedKeys = (page: Page) => page.evaluate(() => window.downloadFixture.forms.map(form => JSON.parse(form.imageKeys)));

test("selected photos that are already loaded download in gallery order without paging", async ({ page }) => {
 await page.goto("/?fixture=delivery-downloads&count=110&paged");
 await page.locator(".grid-cell .select-photo").nth(2).click();
 await page.locator(".grid-cell .select-photo").nth(0).click();
 await page.getByRole("button", { name: "download selected (2)", exact: true }).click();
 expect(await submittedKeys(page)).toEqual([["fixture-0.jpg", "fixture-2.jpg"]]);
 expect(await pageRequests(page)).toBe(0);
});

for (const [backend, calls] of [["paged", 3], ["paged&one-call-selections", 1]] as const) {
 test(`favorites resolve the same files from a ${calls}-call backend`, async ({ page }) => {
  await page.goto(`/?fixture=delivery-downloads&count=110&${backend}`);
  await page.getByRole("button", { name: "download favorites", exact: true }).click();
  await expect.poll(() => submittedKeys(page)).toEqual([["fixture-0.jpg", "fixture-1.jpg"]]);
  expect(await pageRequests(page)).toBe(calls);
 });
}

test("a connection lost while preparing starts no partial download and can be retried", async ({ page }) => {
 await page.goto("/?fixture=delivery-downloads&count=110&paged&hold-pages");
 const favorites = page.getByRole("button", { name: "download favorites", exact: true });
 const release = async (request: number, fail = false) => {
  await expect.poll(() => pageRequests(page)).toBe(request);
  await page.evaluate((fail) => Reflect.get(window, "galleryFixture").releasePage(fail), fail);
 };
 await favorites.click();
 await release(1);
 await release(2, true);
 await expect(page.getByText("Couldn't prepare this download. Please try again.", { exact: true })).toBeVisible();
 expect(await submittedKeys(page)).toEqual([]);
 await favorites.click();
 for (const request of [3, 4, 5]) await release(request);
 await expect.poll(() => submittedKeys(page)).toEqual([["fixture-0.jpg", "fixture-1.jpg"]]);
});

for (const change of ["gallery", "grant"] as const) {
 test(`same-capability refresh retains a stream; changing ${change} aborts it`, async ({ page }) => {
  await page.goto("/?fixture=delivery-downloads");
  await page.evaluate(() => { window.downloadFixture.mode = "stream"; });
  await page.getByLabel("choose location", { exact: true }).check();
  await page.getByRole("button", { name: "download all", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.downloadFixture.fetched.length)).toBe(1);
  await page.evaluate(() => Reflect.get(window, "galleryFixture").refresh());
  await expect(page.getByRole("button", { name: "cancel download", exact: true })).toBeEnabled();
  expect(await page.evaluate(() => window.downloadFixture.aborted)).toBe(0);
  await page.evaluate((change) => change === "gallery"
   ? Reflect.get(window, "galleryFixture").replace("b") : Reflect.get(window, "galleryFixture").renewGrant(), change);
  await expect.poll(() => page.evaluate(() => window.downloadFixture.aborted)).toBe(1);
  expect(await page.evaluate(() => window.downloadFixture.streamCanceled)).toBe(1);
  expect(await page.evaluate(() => window.downloadFixture.saved)).toEqual([]);
  await expect(page.getByRole("button", { name: "download all", exact: true })).toBeEnabled();
  await expect(page.getByRole("status")).toHaveCount(0);
 });
}

test("replacing the gallery cleans up a ZIP with its original capability", async ({ page }) => {
 const requests: Array<{ path: string; query: string }> = [];
 await page.route("**/download/zip/prepare**", async route => {
  const url = new URL(route.request().url());
  requests.push({ path: url.pathname, query: url.search });
  await route.fulfill({ contentType: "application/json", body: JSON.stringify({ status: url.pathname.endsWith("/cancel") ? "canceled" : "queued", requestId: "fixture-request", imageCount: 4, totalBytes: 4 * 1024 ** 3, archiveBytes: 0, processedBytes: 0 }) });
 });
 await page.goto("/?fixture=delivery-downloads&large");
 await page.getByRole("button", { name: "download all", exact: true }).click();
 await expect(page.getByRole("status")).toHaveText("queued ZIP build...");
 await page.evaluate(() => Reflect.get(window, "galleryFixture").refresh());
 await expect(page.getByRole("status")).toHaveText("queued ZIP build...");
 await page.evaluate(() => Reflect.get(window, "galleryFixture").replace("b"));
 await expect.poll(() => requests.length).toBe(2);
 expect(requests[1]).toEqual({ path: "/download/zip/prepare/fixture-request/cancel", query: "?token=fixture-token&accessGrant=fixture-grant" });
 await page.clock.install();
 await page.clock.fastForward(6000);
 expect(requests).toHaveLength(2);
 await expect(page.getByRole("status")).toHaveCount(0);
 await expect(page.getByRole("button", { name: "download all", exact: true })).toBeEnabled();
});
