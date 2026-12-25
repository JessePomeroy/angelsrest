# @jessepomeroy/gallery-delivery

## 0.5.0

### Minor Changes

- 4a445ee: Resume folder and prepared ZIP downloads after a dropped connection. A transfer
  continues from the bytes already received only when the server proves they belong
  to the same version of the file: a strong ETag, the exact missing range, and the
  same size. In every other case that file starts over from zero, up to three times.
  
  Add an optional `onConnection` callback that reports `reconnecting`, `offline`
  and `connected`. While the browser is offline a download waits instead of
  failing, and it continues as soon as the connection returns.
  
  Choosing the same folder again keeps files this page already finished there,
  after confirming they are untouched on disk and still current in the gallery.
  That memory lasts until the page is reloaded. A failed folder save no longer
  leaves an empty file behind. Write access to the folder is now requested as soon
  as it is chosen.

### Patch Changes

- 4ffa30b: Keep waiting for a prepared ZIP when a status check gets no answer or a temporary error. One dropped connection or 503 used to end the download while the server was still building the archive. Checks are now repeated for about half a minute, or for as long as the browser is offline when the caller passes `isOffline`. Refusals such as 403 and 404 still stop at once.

## 0.4.1

### Patch Changes

- c951edb: Share prepared-ZIP download planning for unknown and oversized selections while preserving size limits and request fields.

## 0.4.0

### Minor Changes

- 7fd1934: Use Basic/Full tiers for shared client permissions, including commerce and proofing,
  with backend enforcement that preserves issued recipient links. Export shared
  policy and invoice amounts. Add complete gallery manifest pagination helpers
  shared by hub and spokes.

## 0.3.0

### Minor Changes

- 501ce7f: Add authorized delivery metadata pages and resumable preview-index preparation;
  preserve RAW companions across pages. Maintain per-currency order totals with a
  resumable, independently reconciled historical backfill and day-sensitive query.
  The host must prepare existing gallery indexes before adopting pagination.

## 0.2.1

### Patch Changes

- 8a87219: Centralize chosen-file write, close and abort handling across browser ZIP, folder
  and prepared ZIP downloads. Preserve existing save interfaces, streaming,
  cancellation reasons, picker timing and progress behavior.

## 0.2.0

### Minor Changes

- 955c0fa: Add protected delivery-gallery video playback and media classification.

## 0.1.0

### Minor Changes

- 61fe017: Publish the shared browser gallery-delivery behavior used by photographer CRM hosts.
