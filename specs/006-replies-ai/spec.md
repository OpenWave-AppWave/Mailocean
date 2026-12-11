# Feature Specification: Replies, AI Classification and Leads

**Feature Branch**: `feature/006-replies-ai`

**Created**: 2026-12-11

**Status**: Draft

**Input**: "Reply fetching and AI classification" plus the MVP goal "a lead base built from the classified replies". The owner was away and asked to finish all features; the questions below were decided with the recommended option and are listed under Clarifications for review.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Replies stop sequences (Priority: P1)

MailOcean reads each sending mailbox's inbox every 5 minutes. A message in reply to a campaign message (by `In-Reply-To`/`References`, or from a contact enrolled through that mailbox) is stored and stops that contact's sequence.

**Acceptance Scenarios**:

1. **Given** a contact replies to a campaign message, **Then** within one poll the reply appears in the inbox and the contact's sequence stops with reason "replied".
2. **Given** the campaign option "stop for the whole company", **Then** every active contact of that campaign with the same email domain stops too, except for free mail domains (gmail.com, wp.pl, onet.pl, …).
3. **Given** an automatic reply (out of office, `Auto-Submitted`, `X-Autoreply`), **Then** it is stored as an auto-reply and the sequence continues.
4. **Given** a delivery failure report (from MAILER-DAEMON/postmaster or `multipart/report`) for a campaign message with a permanent status (5.x.x), **Then** the contact is marked invalid and its sequence stops as bounced.
5. **Given** a message that is not related to a campaign, **Then** it is not downloaded beyond its headers and nothing is stored.

---

### User Story 2 - AI classification (Priority: P1)

**Acceptance Scenarios**:

1. **Given** a stored reply, **Then** it is classified as one of: interested, meeting, question, not now, not interested, unsubscribe, wrong person, other, with a one-sentence summary in Polish.
2. **Given** "unsubscribe", **Then** the address is added to the blocklist.
3. **Given** interested, meeting or question, **Then** the contact becomes a lead with status "new".
4. **Given** a member disagrees, **Then** they can change the category; the same effects apply.
5. **Given** AI is not configured or fails, **Then** the reply stays "not classified" and is retried at the next poll; nothing else breaks.

---

### User Story 3 - Inbox (Priority: P1)

**Acceptance Scenarios**:

1. **Given** the inbox, **Then** replies are listed newest first with sender, contact, campaign, category, summary, time and whether they are handled; filters for category, campaign and handled; auto-replies and bounces are hidden unless chosen.
2. **Given** a reply, **Then** its page shows the conversation: our messages to the contact in that campaign and their replies, in order, plus category and "mark handled".
3. **Given** unhandled replies, **Then** the navigation shows their count.

---

### User Story 4 - Leads (Priority: P2)

**Acceptance Scenarios**:

1. **Given** the leads page, **Then** it lists contacts with a lead status (new, in progress, won, lost), their company, last reply category and campaign; the status can be changed; the contact page shows it too.

### Edge Cases

- A mailbox's IMAP folder is rebuilt (UIDVALIDITY changes): MailOcean rescans from the date of its first campaign message.
- At most 200 new messages per mailbox per poll; messages over 2 MB are skipped.
- IMAP login fails: the mailbox is marked "Needs reconnecting".
- The same message seen twice is stored once.

## Requirements *(mandatory)*

- **FR-001** Poll every 5 minutes, mailboxes that have sent campaign mail and are working (paused ones too: replies still arrive).
- **FR-002** Store only messages matched to a contact; body as text with quoted history removed for display and AI, up to 20,000 characters.
- **FR-003** Classification with `OPENAI_MODEL` (default `gpt-6-luna`), strict JSON schema, retried while unclassified (at most 20 per poll).
- **FR-004** Stop reason `replied`; campaign stats show it.
- **FR-005** CLI `reply-poll` for operations and tests.

## Security Requirements

- **SR-501** IMAP through the 002 guard with a 120 s deadline per mailbox; message size and count limits; parsing with `mailparser`.
- **SR-502** Reply content is untrusted: rendered as text only, never HTML; links not made clickable.
- **SR-503** AI receives only the reply text (quotes removed, ≤ 4,000 characters), our message text (≤ 2,000) and the product description; no addresses or names in fields of their own; the provider's answer is validated and only a category from the list and a short summary are stored. Prompt-injection in a reply can at most change its own category.
- **SR-504** Replies are personal data: deleted with the contact; logs carry ids and codes only; DB errors scrubbed.
- **SR-505** `requireMember` on every page and action.

## Clarifications (decided with the recommended option while the owner was away)

- Polling interval 5 minutes; INBOX only.
- Auto-replies do not stop sequences; bounces from reports do.
- "Stop for the whole company" ignores free mail domains.
- Unsubscribe category adds the address to the blocklist automatically.
- Leads are contacts with a lead status; no separate lead records.
- Replying from inside MailOcean is out of scope: members answer from their mailbox (Gmail, etc.).

## Out of Scope

- Sending replies from MailOcean, other folders than INBOX, attachments download, CRM sync.
