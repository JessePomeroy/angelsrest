---
"@jessepomeroy/crm-api": patch
---

Save only what changed when a portfolio gallery draft is edited. An unpublished draft is
updated in place instead of being copied on every autosave; published versions are still
never modified, and each save still returns a new revision id. Adds the optional
`latestSaveId` field to `portfolioGalleryRevisions`.
