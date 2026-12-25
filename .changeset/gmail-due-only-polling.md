---
"@jessepomeroy/crm-api": patch
---

The minute Gmail catch-up now checks a quiet mailbox every five minutes instead of every minute, but only while its push notices are proven to arrive: a notice has come in since the watch was last renewed, and the last run succeeded. A mailbox with an unproven or expiring watch, a failed run, unfinished work, or a notice or send in the last five minutes keeps its one-minute checks. A change found before any notice announced it, or a notice whose run could not cover it, clears `lastNoticeAt` and brings back one-minute checks until a notice is covered. One lost notice can delay mail by up to five minutes plus the run. While push is proven, `policy.staleAfterMs` in the Gmail queries and the matching limit in `queueSend` are seven minutes; otherwise they stay at two. Sends still sync before they submit. No schema or public argument changes; `policy` gains `quietSyncMs`, `quietStaleAfterMs` and `activeMs`.
