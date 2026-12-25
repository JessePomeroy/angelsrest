---
"@jessepomeroy/crm-api": patch
---

Platform functions no longer load Better Auth on every call. Creating a client login, the one operator step that needs it, moves to its own internal mutation in the same transaction, so a failure still leaves no tenant or login behind. The published `api` surface is unchanged; the generated `internal` types gain that mutation.
