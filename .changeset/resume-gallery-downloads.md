---
"@jessepomeroy/gallery-delivery": minor
---

Resume folder and prepared ZIP downloads after a dropped connection. A transfer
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
