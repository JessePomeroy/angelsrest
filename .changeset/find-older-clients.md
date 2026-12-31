---
"@jessepomeroy/crm-api": patch
---

A client search or tag filter looks through up to 500 clients in its first request instead of 50. Older clients appear at once and "continue search" is rarely needed. Installed admin versions need no change; deploying the shared Convex backend remains a separate step.
