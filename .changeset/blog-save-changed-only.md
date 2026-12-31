---
"@jessepomeroy/crm-api": patch
---

Save only what changed when a blog post draft is edited. An unpublished draft is updated in
place instead of being copied on every save, so a much-edited post can still be permanently
deleted. Published versions are still never modified, and each save still returns a new
revision id. Adds the optional `latestSaveId` field to `contentRevisions`.
