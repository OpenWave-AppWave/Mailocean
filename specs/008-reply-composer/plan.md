# Plan: 008

- Schema: `member_message` (id from the browser = idempotency key, reply, contact, mailbox, campaign, sent_by, message_id unique, in_reply_to, references, to_email, subject, body, status sending/sent/failed, error, sent_at). Migration 0010.
- `src/lib/member-reply.ts`: `sendMemberReply` (checks, reservation insert, `smtpSender`, outcome, handled and lead update) and `draftMemberReply` (AI). `usedToday(boxId)` in `sending.ts` counts campaign and hand-written messages (tick, test send, sent-today counter).
- `replies.ts`: thread matching also finds `member_message` ids (verified); `getConversation` and `contactHistory` include hand-written messages.
- UI: composer in `/inbox/[id]` (textarea, "Draft with AI", "Send reply", progress wave, errors); messages pl/en.
- Tests: DB (send, idempotency, blocklist, broken mailbox, handled and lead, threading of the next reply, daily-limit counting); unit (AI draft input and schema); e2e GreenMail (reply arrives in the thread, conversation shows it, the next reply is matched).
