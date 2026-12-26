import { expect, type Page, test } from "@playwright/test";

const PHOTO = "0123456789";
const DROP_AT = 4;

type ResumeFixture = { online: boolean; ranges: Array<string | null>; saved: Record<string, string>; aborted: number };

/** Selects one photo whose connection drops part way and stays down until it is restored. */
async function interruptPhoto(page: Page, reported: "online" | "offline") {
 await page.addInitScript(({ photo, dropAt, reported }) => {
  const state: ResumeFixture = { online: true, ranges: [], saved: {}, aborted: 0 };
  Object.defineProperty(window, "resumeFixture", { value: state });
  // The isolated browser container has no network, where a real value always reads offline.
  Object.defineProperty(navigator, "onLine", { get: () => reported === "online" || state.online });
  Object.defineProperty(window, "showDirectoryPicker", { configurable: true, value: async () => ({
   async getFileHandle(name: string, options?: { create?: boolean }) {
    if (!options?.create) throw new DOMException("Missing", "NotFoundError");
    let text = "";
    return { async createWritable() { return {
     async write(data: ArrayBuffer) { text += new TextDecoder().decode(data); },
     async truncate(size: number) { text = text.slice(0, size); },
     async close() { state.saved[name] = text; }, async abort() { state.aborted++; },
    }; } };
   },
  }) });
  const originalFetch = window.fetch.bind(window);
  window.fetch = async (input, options) => {
   if (!String(input).startsWith("/fixture-download/")) return originalFetch(input, options);
   if (!state.online) throw new TypeError("Failed to fetch");
   const range = new Headers(options?.headers).get("range");
   state.ranges.push(range);
   if (range) {
    return new Response(photo.slice(dropAt), { status: 206, headers: {
     etag: '"v1"', "content-range": `bytes ${dropAt}-${photo.length - 1}/${photo.length}`,
    } });
   }
   let sent = false;
   return new Response(new ReadableStream({ pull(controller) {
    if (sent) {
     state.online = false;
     return controller.error(new TypeError("network error"));
    }
    sent = true;
    controller.enqueue(new TextEncoder().encode(photo.slice(0, dropAt)));
   } }, { highWaterMark: 0 }), { headers: { etag: '"v1"', "content-length": String(photo.length) } });
  };
 }, { photo: PHOTO, dropAt: DROP_AT, reported });
 await page.goto("/?fixture=delivery-downloads");
 await page.getByLabel("choose location", { exact: true }).check();
 await page.getByLabel("Select photo-3.jpg", { exact: true }).check();
 await page.getByRole("button", { name: "download selected (1)", exact: true }).click();
}

const fixture = (page: Page) => page.evaluate(() => {
 const { ranges, saved, aborted } = Reflect.get(window, "resumeFixture") as ResumeFixture;
 return { ranges, saved, aborted };
});

for (const [reported, message] of [
 ["online", "connection lost. reconnecting..."],
 ["offline", "you're offline. waiting to reconnect..."],
] as const) {
 test(`a download interrupted while ${reported} says so, then finishes the same photo`, async ({ page }) => {
  await interruptPhoto(page, reported);
  await expect(page.getByRole("status")).toHaveText(message);
  await page.evaluate(() => {
   (Reflect.get(window, "resumeFixture") as ResumeFixture).online = true;
   window.dispatchEvent(new Event("online"));
  });
  await expect(page.getByRole("status")).toHaveText("saved 1 file.");
  expect(await fixture(page)).toEqual({ ranges: [null, `bytes=${DROP_AT}-`], saved: { "photo-3.jpg": PHOTO }, aborted: 0 });
 });

 test(`a download interrupted while ${reported} can be canceled without saving anything`, async ({ page }) => {
  await interruptPhoto(page, reported);
  await expect(page.getByRole("status")).toHaveText(message);
  await page.getByRole("button", { name: "cancel download", exact: true }).click();
  await expect(page.getByRole("status")).toHaveText("download canceled.");
  expect(await fixture(page)).toEqual({ ranges: [null], saved: {}, aborted: 1 });
 });
}
