---
"@jessepomeroy/crm-api": patch
---

Resolve small favorites and selected delivery-gallery downloads in one call instead of scanning the gallery 48 rows at a time, and page larger download selections 500 rows at a time. Arguments, return shape, file order and recipient checks are unchanged, and a scan already in progress continues from its cursor.
