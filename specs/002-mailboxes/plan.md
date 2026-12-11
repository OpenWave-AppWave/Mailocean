# Implementation Plan: Mailboxes and Sending Domains

**Branch**: `feature/002-mailboxes` | **Date**: 2026-12-11 | **Spec**: [spec.md](spec.md)

## Summary
Team-shared SMTP/IMAP mailboxes discovered from DNS, tested before storing, passwords encrypted (AES-256-GCM). Each mailbox belongs to a sending domain that gets its own DKIM key and DNS checks (SPF, DKIM, DMARC, SURBL, optional Spamhaus DBL). The worker tests mailboxes every 6 hours and domains daily. Details: [research.md](research.md).

## Technical Context
**Language/Version**: TypeScript 5.9, Node 24 · **Dependencies**: + nodemailer 10.6.6, imapflow 2.12.2 (@types/nodemailer dev) · **Storage**: Postgres 18 (2 new tables) · **Testing**: Vitest (unit for secrets, net-guard, discovery parsing, DNS check parsing, error mapping), Vitest+Postgres (mailbox data layer), Playwright (UI flows with a local GreenMail test server), axe · **Constraints**: no plaintext secrets at rest, no connections to internal addresses · **Scale**: tens of mailboxes

## Constitution Check
| Principle | Status |
|---|---|
| I Smallest change | Stdlib for DNS, SSRF guard, crypto, XML avoided; two libraries only | Pass |
| II Security | SR-101..108; gate planned | Pass |
| III Tests | unit + db + e2e incl. abuse cases | Pass |
| IV Respectful sending | limits defaults 30/day, 5 min; DKIM/DMARC tooling | Pass |
| V Design system | screens built on DESIGN.md tokens, designer review | Pass |
Licence allowlist amended (MIT-0, 0BSD) → constitution 1.2.0.

## Source structure
```text
src/lib/secrets.ts (+test)          AES-GCM with key ids
src/lib/net-guard.ts (+test)        resolvePublicHost, port rules
src/lib/mail-discovery.ts (+test)   DNS-only discovery, Microsoft detection, provider caps
src/lib/mail-connection.ts (+test)  SMTP/IMAP login tests, error mapping
src/lib/domain-auth.ts (+test)      DKIM keygen, SPF/DKIM/DMARC/blocklist checks, suggested records
src/lib/mailboxes.ts (+db test)     data layer: create/update/test/pause/delete, domains
src/lib/rate-limit.ts               fixed-window per member
src/app/(app)/mailboxes/…           list, new, [id] edit
src/app/(app)/domains/[id]/…        records and checks
src/worker/index.ts                 schedules mailbox-health, domain-dns
compose.override.yaml               GreenMail (local SMTP/IMAP for e2e)
```
GreenMail 2.1.8 (local only, `compose.override.yaml`) listens on a private Docker address with a self-signed certificate on 3465/3993. The local stack sets `INSECURE_MAIL_TEST_HOSTS=greenmail`; for exactly those hostnames the guard skips the address, port and certificate checks. `compose.yaml` (production) never sets it, and web/worker log a warning at startup when it is set.

## Deployment
New env: `ENCRYPTION_KEYS` (web + worker, required), `SPAMHAUS_DQS_KEY` (optional). Coolify: set as runtime-only.

## Complexity Tracking
`INSECURE_MAIL_TEST_HOSTS` is a test hook inside a security control. Justified: the success path (test + store + health) needs a real mail server in e2e, and mocking the connection would leave the real code path untested. It matches exact hostnames only, is absent from `compose.yaml`, and is announced in the logs.
