# Notes: 008 Replying from MailOcean

## Result

- The conversation view has a composer: plain text, "Draft with AI", "Send reply" (with the progress wave). The answer goes from the mailbox that received the reply to the address that wrote it, in the thread (`Re:`, In-Reply-To, References), with the mailbox signature, DKIM when verified, and a copy in Sent.
- `member_message` (migration 0010) records every hand-written answer with the member who sent it; conversation and contact history show it as "Us · <name>".
- Sending marks the reply handled and moves a "new" lead to "in progress". Hand-written answers count towards the mailbox's daily usage (`usedToday`), so campaigns slow down; they are not blocked by pause or the daily limit, only by a hard ceiling of twice the limit, a broken mailbox or the blocklist.
- Answers to our answers are matched to the thread through `member_message` ids and are verified.
- Fixed on the way: long unbroken text (unsubscribe links) pushed the conversation, preview and contact history wider than a phone screen.

## Decisions taken while the owner was away

Recipient = the address that wrote (Reply-To ignored); no unsubscribe footer in 1:1 answers; daily limit counts but does not block; no attachments/HTML/CC; AI drafts in the reply's language.

## Security gate

- security-reviewer and a recheck found no critical, high or medium issues. All 6 lows are fixed:
  - the member must confirm when the recipient isn't the contact's address;
  - sending stops at a hard ceiling of twice the daily limit;
  - errors before the SMTP call never leave a row stuck in "sending";
  - an unclear SMTP outcome never auto-resends the same draft;
  - AI drafts are rejected if they contain links, domains or addresses, and invisible characters are stripped;
  - `textForAi` masks addresses, links and phone numbers and cuts quotes, for both classification and drafts.
- Recheck leftovers are fixed too: the wording of the "uncertain" error, bare domains in drafts, and SR-804 now matches what is sent.
- Semgrep: only the accepted GreenMail TLS bypass in e2e. `pnpm audit`: the known dev-only esbuild advisory.

## Tests

- Unit:
  - the AI draft input and its filters;
  - `textForAi`.
- DB:
  - one send per draft id;
  - headers and recipient;
  - handled flag and lead status;
  - daily usage;
  - threading of the next reply, verified;
  - conversation contents;
  - a refusal can be retried, an uncertain send is not;
  - blocklist, broken mailbox, empty body.
- E2E (GreenMail):
  - the composer sends;
  - the contact receives the answer in the thread;
  - the contact's answer lands in the same conversation;
  - the lead moves to "in progress".
- Visual: the composer checked at 1440 light (live AI draft) and 390 dark.
