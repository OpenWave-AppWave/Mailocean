# Plan: 009

- Schema (migration 0011):
  - `mailbox.warmup_enabled`, `warmup_started_at`, `warmup_daily_max`, `warmup_reply_rate`, `warmup_next_at`;
  - `warmup_message` (from/to mailbox cascade, parent, message_id unique, subject, status, error, placement, sent_at, checked_at).
- `src/lib/warmup-content.ts`: phrase library and `warmupMessage(random)`, `warmupReply(random)`.
- `src/lib/mail-connection.ts`: `inspectWarmup(server, credentials, messageIds)` runs one guarded IMAP session. It finds the junk folder (special-use or name) and ensures the "MailOcean Warmup" folder exists. Messages in junk move to INBOX; every found message is marked \Seen and moved to the folder. It returns the placement per Message-ID.
- `src/lib/warmup.ts`:
  - `warmupQuota`;
  - `runWarmupTick({ sender, inspector, now, random, anyTime })`: inspect first, then replies, then sends; the mailbox is reserved through `warmup_next_at`;
  - `setWarmup`, `warmupStatus`, `warmupPoolSize`.
- Worker `warmup-tick` (*/5) and CLI `warmup-tick [--any-time]`. `--any-time` ignores the hours, the spacing and the inspection delay; it is meant for tests and manual runs.
- `replies.ts`: skip mail from our own mailbox addresses.
- UI: a "Warm-up" section on `/mailboxes/[id]` with the settings form and health, and a pool warning.
- Tests:
  - unit: quota, content;
  - DB: ramp, partner choice, placement, missing, replies, reservation, settings;
  - e2e: two GreenMail accounts warm each other up, messages end up in the folder, the health shows inbox placement.
