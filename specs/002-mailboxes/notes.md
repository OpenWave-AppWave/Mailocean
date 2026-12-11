# Notes: 002 Mailboxes and Sending Domains

## Result

- Mailboxes: add (DNS discovery → settings → SMTP+IMAP login test → save), list with status and today's usage, edit, test now, pause/resume, delete. Shared by the team, "added by" shown.
- Sending domains: per-domain DKIM key (selector `mailocean`, RSA 2048, private key encrypted), records to publish (DKIM, DMARC, SPF for Google), SPF/DKIM/DMARC/SURBL/Spamhaus DBL checks daily and on demand, DMARC report address.
- Health: worker `mailbox-health` every 6 h, `domain-dns` daily 04:30 Europe/Warsaw; nav badge counts broken, unpaused mailboxes.
- Microsoft 365 / Outlook.com refused with an explanation (no OAuth yet).

## Shortcuts

- "Sent today" is always 0 until 005-sending records messages.
- Rate limit is in memory (single web container). Move to Postgres if web scales out.
- DKIM signing of outgoing mail comes with 005-sending; this feature only generates and publishes the key.
- The daily-limit cap per provider is enforced in the server action and by the input's `max`; no automated test sends an over-cap value past the browser check.
- "Needs reconnecting" after a password change is covered by the DB test (`checkAllMailboxes` with a failing tester); GreenMail cannot change a user's password at runtime, so e2e does not cover it.

## Security gate

- Semgrep (`p/typescript`, `p/nodejs`, `p/secrets`, `p/owasp-top-ten`): 0 findings.
- `pnpm audit`: only the accepted moderate esbuild advisory via drizzle-kit (dev).
- Security review (independent agent): 1 high, 1 medium, 3 low, 4 informational. All fixed:
  - High: editing a mailbox's host without a password would have sent the stored password to the new host. A changed host or port now requires the password again; DB test asserts the tester is never called.
  - Medium: no overall time limit on SMTP/IMAP tests (trickling server could stall the health job). Hard 20 s deadline per protocol; worker runs 5 at a time with a 1 h job expiry.
  - Recheck: all fixes pass; it found that `transport.close()` left the SMTP socket open after the deadline. SMTP now uses `SMTPConnection` directly and the deadline destroys the socket; verified with a throwaway TLS server that trickles bytes during AUTH (result `timeout` after 20 s, socket closed).
  - Low: one failing row stopped batch jobs (now per item, logged by id); discovery had no rate limit and returned internal SRV targets (rate-limited, internal names dropped); missing IPv6 ranges `64:ff9b:1::/48`, `fec0::/10`.
  - Info: `requireMember` in `generateMetadata`; EHLO name `mailocean`; raw SPF/DMARC records no longer stored; duplicate key ids rejected.
- Found during implementation: `BlockList` mixes IPv4 with IPv4-mapped IPv6 rules (every IPv4 was blocked); GreenMail accepted any password because of `-Dgreenmail.auth.disabled=false`; `secrets.ts` crashed obscurely when `ENCRYPTION_KEYS` was unset.

## Deploy

- Coolify needs `ENCRYPTION_KEYS` as a runtime-only variable before deploying (compose refuses to start without it). Keep a copy of the key outside Coolify: without it stored passwords and DKIM keys are lost.
- `SPAMHAUS_DQS_KEY` optional.
