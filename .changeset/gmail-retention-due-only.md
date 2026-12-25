---
"@jessepomeroy/crm-api": patch
---

The minute retention run reads only Gmail conversations that have expired or whose erasure was interrupted, instead of every stored conversation. A run with nothing due is one call and no documents. The 30-day deadline, unresolved-send holds and erasure stages are unchanged. Adds the `gmailConversations.by_deletingAt` index, which Convex fills during deploy; existing rows need no migration. The published `api` surface is unchanged; the generated `internal` and `dataModel` types gain the run's arguments and the index.
