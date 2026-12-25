---
"@jessepomeroy/gallery-delivery": patch
---

Resume folder and prepared ZIP downloads after a dropped connection. Transfers
continue from the bytes already received with a Range request validated by the
stored file's ETag, and start over when that version changed. Choosing the same
folder again keeps files this page already finished there, after confirming they
are untouched on disk and still current in the gallery. Failed saves no longer
leave an empty file behind.
