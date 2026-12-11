# Notes: 005 Launching Campaigns and Sending

## Result

- Launch / pause / resume (launch only when 004 readiness is complete); audience enrolled at launch and every tick (new list members join running campaigns).
- Worker `send-tick` every minute (and CLI `send-tick`): per mailbox at most one message per tick, within the campaign window and time zone, mailbox daily limit (Warsaw day) and gap + random 0-50 %, campaign daily new-contact budget, follow-ups first, sticky mailbox per contact, threading (`Message-ID`, `In-Reply-To`, `References`, "Re:"), deterministic A/B choice.
- Every message: signature, editable unsubscribe text + personal link, `List-Unsubscribe` + `List-Unsubscribe-Post` (RFC 8058). Public `/u/<token>` page with a confirm button and `/api/unsubscribe/<token>` one-click POST; unsubscribes go to the blocklist and stop all running sequences of the contact.
- DKIM signing when the domain's MailOcean DKIM record is verified; copy to Sent over IMAP for non-Google mailboxes.
- Failures: RCPT 5xx → contact invalid, stopped as bounced; message refused (DATA) or RCPT 4xx → retried, stopped after 3; login failure → mailbox "Needs reconnecting"; MAIL FROM 5xx → mailbox "Connection problem"; connection blips → mailbox waits 30 min.
- Test send to the member's own address; sent-message history on the contact; real "sent today" counter; campaign stats.

## Shortcuts and accepted risks

- Mailboxes in a tick are processed one after another (exact budgets); a slow server costs up to ~80 s per tick.
- Several independent runners (worker + manual CLI at the same moment) can overshoot a campaign's daily new-contact budget by a few; steps are still never sent twice.
- Test sends are not counted against the mailbox limit (10 per minute per member, own address only).
- `ENCRYPTION_KEYS`: unsubscribe links are signed with keys derived from it; keep old keys listed after a rotation for as long as delivered mail may be acted on.
- Links assume the app runs at the root of `BETTER_AUTH_URL` (no sub-path).
- Asynchronous bounces and replies arrive with 006.

## Security gate

- Semgrep: 1 finding, accepted: TLS verification off in `e2e/sending.spec.ts` for GreenMail's self-signed certificate on the loopback (test only, commented).
- `pnpm audit`: unchanged; no new dependencies.
- Independent review: 0 critical/high; 3 medium, 6 low. Fixed:
  - M1 worker lacked `BETTER_AUTH_URL` (and the token key): worker gets the URL, fails fast without it; links are absolute or nothing is sent.
  - M2 duplicate sends and limit bypass under concurrency: mailbox reservation by conditional update, "sending" row reserved with the step before SMTP under a unique index, per-mailbox clock, abort signal. Test: three concurrent ticks send each step once.
  - M3 links died with the campaign or a secret rotation: `unsubscribe_link` per contact and address, signed with keys derived from `ENCRYPTION_KEYS` (rotation-safe).
  - L1 personal data in job output/logs, L2 misread SMTP errors, L3 budget overshoot within a tick, L4 one mailbox stopping all, L5 test sends from unusable mailboxes, L6 unsubscribing the wrong address.
  - Recheck found N1 (crash before sending counted as sent) and N2 (message refusals disabling mailboxes); both fixed with DB tests.
- Found while testing: the preview kept an empty mailbox after the audience was saved (test send failed with "Not found").

## Tests

- Unit 141, DB 38 (sending: launch gating, rotation, gaps, budgets, threading, auto-enrol, unsubscribe, bounce, pause, concurrency, error classes, crash before send, window, login failure).
- E2E against GreenMail: launch → `send-tick` → mail read over IMAP with headers and threading → unsubscribe page and one-click → third step not sent → blocklist, stats, history, counter. Full suite 35/35 on a clean database.
- The local dev database was reset before the full run: 811 accumulated test members made the team page exceed e2e timeouts (not a regression).
