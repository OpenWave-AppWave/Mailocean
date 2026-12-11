# Feature Specification: 009 Mailbox warm-up

**Feature branch**: `feature/009-warmup` (stacked on 008)
**Status**: Implemented, PR open

## Goal

New or quiet mailboxes build a sending reputation before, and while, they run campaigns. The team's own mailboxes write to each other in natural-looking conversations, at a volume that rises day by day. The receiving side opens the messages, rescues them from spam and sometimes answers, which are the signals mailbox providers reward. Members see how often warm-up mail lands in the inbox, so a reputation problem shows up before it hurts a campaign.

## User stories

1. **Turn warm-up on (P1)**: on a mailbox page a member enables warm-up and sets the daily maximum (5–40, default 20) and the reply rate (0–50 %, default 30 %). The volume starts at 2 a day and grows by 2 a day up to the maximum. Turning it off stops it; turning it on again restarts the ramp.
2. **Warm-up runs by itself (P1)**: every 5 minutes the worker:
   - sends due warm-up messages between 07:00 and 20:00 Europe/Warsaw, spread over the day, from each enabled mailbox to another enabled one (a different domain when possible);
   - checks each recipient over IMAP:
     - a message in spam is moved to the inbox (and counted as spam);
     - every found message is marked read and moved to a "MailOcean Warmup" folder, so warm-up mail never clutters the inbox;
     - at the reply rate, the recipient answers in the thread.
3. **Health (P1)**: the mailbox page shows:
   - the day of warm-up;
   - today's sent count against today's quota;
   - over the last 7 days, how many of its warm-up messages landed in the inbox, in spam, or went missing, with the inbox rate.
   
   A warning appears when fewer than two working mailboxes have warm-up on.

## Requirements

- FR-901 Warm-up mail goes only between MailOcean mailboxes that have warm-up on and status "ok". Never to anyone else.
- FR-902 Warm-up messages are recognised by their Message-ID (stored when sent). There are no tags in the subject or body.
- FR-903 Content: short plain-text business-style messages assembled from a phrase library (Polish, sometimes English). No links, images or tracking. The sender's display name is the sign-off.
- FR-904 Warm-up has its own quota. It does not count towards the campaign daily limit, and pausing campaigns on a mailbox does not stop it. A mailbox whose login fails stops warm-up until it works again.
- FR-905 A message not found 6 hours after sending is counted as "missing".
- FR-906 Reply-poll ignores mail between MailOcean mailboxes, so warm-up never shows up as a reply.
- FR-907 Data: `warmup_message` rows (sender, recipient, Message-ID, parent, status, placement). Deleting a mailbox deletes its warm-up history.

## Security

- SR-901 Settings change only through a member-authenticated, zod-validated action with fixed bounds.
- SR-902 IMAP and SMTP go through the existing guarded connections (`resolvePublicHost`, vetted IP, TLS servername). Credentials are decrypted only for the connection.
- SR-903 IMAP work per mailbox is bounded: at most 50 messages per run, a 120 s deadline, only searches by Message-ID, and flag and move operations only on messages we sent.
- SR-904 Logs record mailbox ids and codes only.

## Clarifications

### Session 2026-12-11 (decided while owner away, recommended options)

- Q: Warm-up network? → A: only the team's own mailboxes (no external pool). It needs at least two, ideally on different domains or providers.
- Q: Ramp and defaults? → A: start at 2 a day, add 2 a day, maximum 20 (adjustable 5–40); reply rate 30 %.
- Q: Hours? → A: 07:00–20:00 Europe/Warsaw, every day.
- Q: Where does warm-up mail end up? → A: in a "MailOcean Warmup" folder in each mailbox, marked read. It is not filed in Sent.
- Q: Content? → A: a phrase library instead of AI (no cost, no personal data, enough variety).

## Out of scope

An external warm-up network, AI-written warm-up content, scheduling by weekday, automatic campaign throttling based on warm-up health.
