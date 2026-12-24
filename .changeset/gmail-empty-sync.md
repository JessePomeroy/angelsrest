---
"@jessepomeroy/crm-api": patch
---

A Gmail sync that finds no new mail now finishes in one mutation instead of six further calls. The mailbox no longer looks like it is recovering during those runs, so an open conversation does not pause sending. Runs with new mail, recovery and the one-minute schedule are unchanged. The published `api` surface is unchanged; the generated `internal` types gain `gmailState.finishEmptySync`.
