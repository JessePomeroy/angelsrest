---
"@jessepomeroy/crm-api": patch
---

The minute Gmail poll now syncs a mailbox only when something needs it: unfinished work, a watch due for renewal, a failed run due for retry, or no completed sync for five minutes. Before, it synced every connected mailbox every minute. Failed runs back off from the next minute up to five minutes. If push notices stop, new mail still appears within six minutes plus the run itself. `gmailPolicy.staleAfterMs` rises from two to eight minutes to match, so the admin and `queueSend` do not call a healthy mailbox stale. Sends still sync before they submit, and lost or stuck sends are still recovered every minute. Adds the optional `gmailMailboxes.syncFailure` field; existing rows need no migration. The published `api` functions are unchanged; `policy` in the Gmail queries gains `syncIntervalMs`.
