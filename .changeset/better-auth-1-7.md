---
"@jessepomeroy/crm-api": patch
---

Move the shared login server to Better Auth 1.7 and refresh the linked Google account
by its own id, which 1.7 requires. The generated API is unchanged; deploying the shared
Convex backend remains a separate step.
