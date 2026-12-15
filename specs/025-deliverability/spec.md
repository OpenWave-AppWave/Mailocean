# 025 Deliverability protection

Owner's picks from the "what is missing" list: 1 (automatic protection), 2 (address verification), 5 (recipient time zone), 6 (ramp of new mailboxes), 13 (DMARC reports). Google Postmaster Tools: later.

## Owner's answers (2026-12-15)

1. **Mailbox guard**: pause a mailbox when over 5% of its last 50 sends bounced (at least 20 sends), or after 3 hard bounces in a row.
2. **Campaign guard**: pause the whole campaign when over 5% of its last 100 sends bounced.
3. **Notice**: a banner in the app and a mail to the member who added the mailbox or campaign (system SMTP).
4. **Out of office**: with a return date in the auto-reply, the next step moves to the business day after it (at most 30 days); without a date nothing changes.
5. **Verification**: MillionVerifier (key in Integrations); in the background right after a contact is added, and again before the first message if the result is older than 90 days.
6. **Catch-all and unknown**: sent, but flagged and counted separately in statistics; invalid and disposable addresses are never mailed.
7. **Time zone**: from the contact's country and state (Apollo and Maps give them), changeable by hand on the contact; campaign sending hours count in the recipient's time; unknown → the campaign's zone.
8. **Ramp**: per mailbox across campaigns: 10 a day from the first campaign send, +5 a day up to the mailbox limit; 20 to start after at least 14 days of warm-up.
9. **DMARC**: reports arrive at a connected mailbox (the domain's report address); MailOcean reads them over IMAP, unpacks gzip/zip and shows per domain who sent as it and whether SPF/DKIM/DMARC passed, with an alert for failing senders.

## Decisions (made without asking)

- Hard bounce for the guard: a 5xx refusal at send time or a bounce report with a permanent status. Unknown report statuses do not pause anything (reports can be forged); statistics still count them.
- Resuming a mailbox or campaign the guard paused starts its count afresh.
- The manual time zone is the contact's `timezone` field (also importable from CSV); the contact form edits it with a select.
- Verification fails open: when MillionVerifier is out of credits or down, mail goes out and Integrations shows the problem.
- A contact outside its window is moved to the window's next opening, so it never blocks the contacts behind it.
- Unauthenticated DMARC reports are bounded instead of verified: only reports about a domain whose report address is the receiving mailbox, a finished period of at most a week, at most 20 reports per domain a day, counts capped.
- Send-time bounces were not counted in 024's statistics (they matched `error = 'bounce'`, but the stored code is `smtp_5xx`); fixed.

## Security requirements

- SR-2501 Report parsing is linear in its input (no backtracking regex over attacker mail); decompression is capped.
- SR-2502 DMARC reports change only the statistics of the domain whose report mailbox received them.
- SR-2503 The verification key is only sent to MillionVerifier; contact addresses go there only when a key is saved.
- SR-2504 Pause notices go to active members only.
