---
"@jessepomeroy/gallery-delivery": patch
---

Keep waiting for a prepared ZIP when a status check gets no answer or a temporary error. One dropped connection or 503 used to end the download while the server was still building the archive. Checks are now repeated for about half a minute, or for as long as the browser is offline when the caller passes `isOffline`. Refusals such as 403 and 404 still stop at once.
