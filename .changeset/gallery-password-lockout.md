---
"@jessepomeroy/crm-api": patch
---

Stop counting wrong tries at an earlier gallery password once the photographer sets a new
one, so the new password works at once instead of after the 15-minute lockout. The generated
API is unchanged; deploying the shared Convex backend remains a separate step.
