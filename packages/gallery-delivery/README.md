# `@jessepomeroy/gallery-delivery`

Shared browser-side behavior for private client gallery delivery hosts.

The package owns download planning, download destinations, streamed browser ZIP creation, prepared ZIP orchestration, display-image derivation, file-type policy, and concurrency-safe optimistic favorite state.

Host applications remain responsible for Svelte components, branding, copy, routes, authentication cookies, Convex calls, and Worker configuration. Import the narrow subpath that owns the behavior you need, for example:

```ts
import { createGalleryDownloadPlan } from "@jessepomeroy/gallery-delivery/download-plan";
```

## Folder saves

`chooseGalleryDownloadRoute` picks the folder whenever the visitor chooses a location and the browser supports it, at any size or number of files. The first file downloads alone, then up to four at a time. Names follow gallery order. A failure stops the files after it, while earlier ones still finish; canceling stops them all.

## Interrupted downloads

Folder and prepared ZIP saves continue after a dropped connection. Bytes are appended only when the Worker returns exactly the missing range with the same strong ETag and size. Anything else starts that file over, and the save fails after three restarts.

- Pass `onConnection` to show `reconnecting` or `offline`, and clear it on `connected`. A folder save reports a lost connection only while none of its files is arriving. Online retries stop after about 30 seconds without progress. While the browser is offline the save waits until it is back or canceled.
- Choosing the same folder again skips files this page already finished there. The list is kept in memory only, so after a reload every file is downloaded again under a new name.
- A failed folder save removes the empty file it created. A failed prepared ZIP save leaves an empty file: the browser's save dialog creates or empties the chosen file first, so the page cannot tell a new file from the customer's own and never deletes it.
