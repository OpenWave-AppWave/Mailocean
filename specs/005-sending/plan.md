# Implementation Plan: 005

- Schema changes + migration.
- `src/lib/unsubscribe-token.ts` (+unit), `src/lib/compose-message.ts` (+unit: headers, footer, threading, display-name cleaning), business-day helper.
- `src/lib/mail-connection.ts`: `createSmtpTransport(server, credentials, dkim?)`, `appendToSent(server, credentials, raw)` on the existing guard.
- `src/lib/sending.ts`: launch/pause/resume, enrolment, `runSendTick(sender?)`, test send, unsubscribe, stats, history, sent-today counts (+db tests with a fake sender).
- Worker `send-tick` every minute; CLI `send-tick`.
- UI: campaign status bar and stats, unsubscribe text, test send in preview, contact history, mailbox counter, public `/u/[token]` page and `/api/unsubscribe/[token]` POST; proxy public paths.
- E2E against GreenMail: launch, tick, messages received with headers and threading, unsubscribe page, blocked afterwards. GreenMail IMAPS mapped to 127.0.0.1:3993 for the test to read mail.
- No new dependency (nodemailer, imapflow already present).
