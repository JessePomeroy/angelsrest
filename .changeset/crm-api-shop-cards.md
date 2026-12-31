---
"@jessepomeroy/crm-api": minor
---

Add `catalogProductGraphs.listShopCards`: the products on sale now, with only what a shop index shows (title, address, picture, starting price, shop order and, for a print set, its description and first two pictures). At 40 products it returns about 11 KB instead of about 165 KB. The order matches `listPublished`.

A site can now publish 100 products instead of 40. `listPublished` keeps its arguments, its result and all its checks, and also accepts 100. Because it reads every photo and private file in one query, publishing past 40 products is refused with the existing "Catalog public product limit exceeded" error if the shop would become too big for that query.

Deploy this backend only after the Angels Rest site that no longer stops at 40 products is live. There is no schema change.
