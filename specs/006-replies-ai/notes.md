# Notes: 006 Replies, AI Classification and Leads

## Result

- Worker `reply-poll` every 5 minutes (and CLI `reply-poll`): INBOX of every working mailbox that has sent campaign mail; headers first, full source only for messages from contacts the mailbox wrote to, with our Message-ID domain in the thread headers, or from MAILER-DAEMON/postmaster. Cursor: UIDVALIDITY + last UID; a rebuilt folder rescans from the first campaign message.
- Replies stop the contact's sequences (reason "replied"); with the campaign option also the rest of the company domain (not for free mail). Auto-replies are kept but do not stop. Permanent bounce reports mark the contact invalid and stop it as bounced.
- AI classification (`gpt-6-luna` default): 8 categories and a one-sentence Polish summary; unsubscribe → blocklist; interested/meeting/question → lead "new". Members can override the category (theirs wins over a later AI answer).
- Inbox (filters, conversation view, handled flag, nav badge), Leads (status new / in progress / won / lost), replies and lead status on the contact, "Replied" in campaign stats.

## Decisions taken while the owner was away (recommended options)

- Poll every 5 minutes, INBOX only; auto-replies don't stop; company stop ignores free mail; unsubscribe category blocks automatically; leads are a status on the contact; no replying from inside MailOcean.

## Shortcuts and accepted risks

- A message that fails to parse or store is logged by id and skipped (the cursor moves on); only a lost database connection makes the poll retry it.
- Summaries are always in Polish.
- Matching by sender address uses the newest enrolment on that mailbox.

## Security gate

- Review (security-reviewer, two rechecks): 0 critical/high. Fixed: spoofed senders (a reply is "verified" only in a thread with our own Message-ID; unverified ones never stop a company or block automatically, members can block by hand), bounded polling (2,000 headers, 200 messages, 2 MB / 256 KB per message, 25 MB per poll, cursor saved per message, poison messages skipped, only a lost database retries), control characters in Message-IDs, reply-created blocklist rows lifted on reclassification unless a link, member or other reply also blocked, auto-reply subjects anchored, `store: false` and the step template instead of the sent text for the AI, sender address always shown, IMAP arrival time, cursor reset on account change, 64-bit UIDs.
- Semgrep: only the accepted GreenMail TLS bypass in `e2e/mail.ts` (loopback test server). `pnpm audit`: the known dev-only esbuild advisory.

## Tests

- Unit: reply-parse (auto-reply, bounce, quotes, free mail), reply-ai (schema, data sent), ai-draft through the shared `openai.ts`.
- DB: thread match, unrelated mail ignored, duplicates once, auto-reply keeps running, company stop with and without free mail, bounce report, AI/member categories, leads, unsubscribe.
- E2E (GreenMail): campaign sends, contact replies over SMTP, `reply-poll` → inbox, conversation, category → lead, handled, leads page, follow-up not sent, "Replied" stat.
