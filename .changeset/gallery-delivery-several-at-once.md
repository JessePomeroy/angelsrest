---
"@jessepomeroy/gallery-delivery": minor
---

Save up to four photos at a time into a chosen folder. The first photo still downloads alone, so it is ready as early as before.

Filenames, duplicate numbers and progress counts stay the same. Each photo resumes on its own after a dropped connection. When one fails, the photos before it still finish and the ones after it stop. Canceling stops all of them and removes their unfinished files.

When a photo is answered with 408, 429, a server error or 403, it is asked for again a few times before the save stops.

`onProgress` now also reports the first photo with `completed: 0`, and then photos in the order they finish, which can differ from the gallery order. `onConnection` reports a lost connection only while none of the photos is arriving.
