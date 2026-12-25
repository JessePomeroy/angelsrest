---
"@jessepomeroy/crm-api": patch
---

`galleries.reorderImages` now writes only the images whose order changes. The
admin grid sends every image on each drag, so moving one image 10 places in a
2,000-image delivery gallery wrote 2,000 rows and now writes 11. Every image is
still checked against the first image's site before any write, and the arguments
and result are unchanged.
