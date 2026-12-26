---
"@jessepomeroy/crm-api": major
---

Remove the first-generation single-print catalogue API. No current host, shared admin release or client site calls it, and on 2026-12-25 production and staging held no V1 product or revision rows.

Removed functions, all replaced by the function of the same name in `catalogProductGraphs`:

- `catalogProducts.createDraft`, `saveDraft`, `discardDraft`, `getEditorState`, `listForEditor` and `remove`.

Admin 7 dropped its V1 editor. Admin 3.41.6 (archived Reflecting Pool) still contains it, but always picks `catalogProductGraphs` first.

There is no schema change. The `catalogProducts` tables are still the V2 store, and V2 functions still refuse any row without `graphVersion: 2`.
