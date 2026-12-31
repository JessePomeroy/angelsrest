---
"@jessepomeroy/gallery-delivery": minor
---

Save straight to a chosen folder at any gallery size. `chooseGalleryDownloadRoute` now returns `folder` whenever the visitor chooses a location and the browser can save to a folder, also for a `tooLarge` plan. Before, a selection over 1 GB waited for one ZIP built on the server, and one over 2,000 files always failed.

Browsers that cannot save to a folder, and downloads without a chosen location, still get the prepared ZIP. Hosts that tell visitors to expect a ZIP after choosing a location should check that wording.
