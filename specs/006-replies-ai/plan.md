# Plan: 006

- Dependency `mailparser` (MIT) after `pnpm audit`.
- `src/lib/reply-parse.ts` (pure): quote stripping, auto-reply and bounce detection, message-id extraction, free-mail domains (+unit).
- `src/lib/openai.ts`: shared Responses call; `ai-draft.ts` uses it; `src/lib/reply-ai.ts` classification (+unit with fake fetch).
- `src/lib/mail-connection.ts`: `fetchInbox(server, credentials, cursor, wanted)`.
- `src/lib/replies.ts`: poll, match, store, stop, bounce, classify, effects, inbox/leads queries (+db tests with fake fetcher and classifier).
- Worker `reply-poll` every 5 min; CLI `reply-poll`.
- UI: Inbox (list, filters, conversation, category, handled), Leads, nav item with badge, contact page replies + lead status, campaign stats "Replied".
- E2E: GreenMail; reply sent over SMTP to the mailbox's account referencing our Message-ID → `reply-poll` → inbox shows it, sequence stopped.
