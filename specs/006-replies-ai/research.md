# Research: 006

- **D1 Parsing: `mailparser` 3.15.4 (MIT, nodemailer's author).** Handles MIME, charsets (iso-8859-2, windows-1250), quoted-printable, multipart/report. Writing a MIME parser is not worth the risk.
- **D2 Fetching: imapflow.** Headers and envelope first (`fetch` with `envelope`, `size`, selected headers) for every new UID, source only for messages that match (our Message-ID domain in `In-Reply-To`/`References`, a known contact address, or a bounce sender). Cursor per mailbox: UIDVALIDITY + last UID.
- **D3 Matching.** Message-IDs we generate are `<uuid@sender-domain>`; lookup `sent_message.message_id` for any id in `In-Reply-To`/`References`; else the newest enrolment on this mailbox for the sender address.
- **D4 Auto-replies.** RFC 3834 `Auto-Submitted` (anything but `no`), `X-Autoreply`, `X-Autorespond`, `Precedence: auto_reply`, and subject patterns (out of office, automatic reply, nieobecność, autoodpowiedź, urlop).
- **D5 Bounces.** Sender `mailer-daemon|postmaster`, or `multipart/report; report-type=delivery-status`; permanent when a `Status: 5.x.x` line is present; the original Message-ID is found in the attached headers.
- **D6 Quote stripping.** Cut at the first line matching `On … wrote:`, `W dniu … pisze:`, `-----Original Message-----`, `Od: … Wysłano:`/`From: … Sent:` header blocks, or a run of `>` lines.
- **D7 OpenAI call shared with 004** (`src/lib/openai.ts`): Responses API, strict schema, 60 s timeout, status-only logging.
