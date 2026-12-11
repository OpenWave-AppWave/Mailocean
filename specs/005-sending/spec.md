# Feature Specification: Launching Campaigns and Sending

**Feature Branch**: `feature/005-sending`

**Created**: 2026-12-11

**Status**: Draft

**Input**: "Sending with per-mailbox limits and unsubscribe." Owner's answers: every message has an unsubscribe footer (default text PL/EN, editable per campaign) and a one-click unsubscribe header; the link opens a page with a "Unsubscribe me" button; unsubscribes go to the blocklist. Contacts added to a list while a campaign is active join it automatically. A copy goes to the mailbox's Sent folder over IMAP for providers other than Gmail. Active campaigns can be edited; changes apply to later sends. Also: "send a test to me", sent-message history on the contact, random gaps (mailbox gap + 0–50 %), DKIM signing only when our DKIM record is verified, a real "sent today" counter. Acceptance: "I launch a campaign to 2–3 of my test addresses from a real mailbox; emails arrive within the sending window with gaps, the follow-up arrives in the same thread, the unsubscribe link works and blocks further sends."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Launch, pause and resume (Priority: P1)

**Acceptance Scenarios**:

1. **Given** a ready campaign (004 readiness), **When** a member launches it, **Then** its status becomes Active and its audience is enrolled; a campaign that is not ready cannot be launched.
2. **Given** an active campaign, **When** a member pauses it, **Then** nothing more is sent until it is resumed; resuming continues where each contact left off.
3. **Given** an active campaign, **When** a contact is added to one of its lists, **Then** the contact is enrolled automatically (if sendable).
4. **Given** an active campaign, **When** a member edits the sequence, **Then** later sends use the new content; steps already sent stay in the history.

---

### User Story 2 - Sending within limits (Priority: P1)

**Acceptance Scenarios**:

1. **Given** an active campaign, **Then** messages are sent only on the campaign's sending days and hours in its time zone.
2. **Given** a mailbox, **Then** it never sends more than its daily limit across all campaigns, and waits its minimum gap plus a random 0–50 % between messages.
3. **Given** a campaign, **Then** at most its daily limit of contacts receive their first message per day.
4. **Given** several mailboxes, **Then** each new contact is assigned to the mailbox with the most remaining capacity and gets the whole sequence from it.
5. **Given** a step after the first, **Then** it is sent its delay in days (or business days) after the previous one, as a reply in the same thread (`In-Reply-To`, `References`, "Re: " subject) unless the step has its own subject.
6. **Given** a recipient who is blocked, unsubscribed, deleted or marked invalid in the meantime, **Then** nothing is sent and their sequence stops.

---

### User Story 3 - Unsubscribe (Priority: P1)

**Acceptance Scenarios**:

1. **Given** any campaign message, **Then** it ends with the campaign's unsubscribe text and a personal link, and carries `List-Unsubscribe` and `List-Unsubscribe-Post: List-Unsubscribe=One-Click` headers.
2. **Given** the link, **When** the recipient opens it, **Then** a page (PL/EN) shows the masked address and an "Unsubscribe" button; opening alone changes nothing.
3. **Given** the button or a one-click POST from the mail provider, **Then** the address is added to the blocklist and every active sequence for it stops; repeating it is harmless.
4. **Given** a forged or altered link, **Then** nothing happens and a neutral error is shown.

---

### User Story 4 - Delivery details (Priority: P2)

**Acceptance Scenarios**:

1. **Given** a domain whose MailOcean DKIM record is verified, **Then** messages from its mailboxes are DKIM-signed with selector `mailocean`; otherwise they are sent unsigned.
2. **Given** a mailbox that is not Gmail/Google Workspace, **Then** a copy of each sent message is stored in its Sent folder (failure to store does not fail the send).
3. **Given** the SMTP server refuses the recipient permanently (5xx), **Then** the contact is marked invalid, their sequence stops as bounced.
4. **Given** the SMTP login fails, **Then** the mailbox is marked "Needs reconnecting" and is skipped until fixed; temporary errors are retried after 30 minutes, at most 3 times.

---

### User Story 5 - Test send, history and counters (Priority: P2)

**Acceptance Scenarios**:

1. **Given** the preview of a contact, **When** a member clicks "Send test to me", **Then** the chosen step/variant, rendered for that contact, is sent from the chosen mailbox to the member's own address with "[TEST]" in the subject; it is not recorded as a campaign send.
2. **Given** a contact, **Then** its page lists every message sent to it: campaign, step, subject, mailbox, time, status, and the body on demand.
3. **Given** the mailbox list, **Then** "sent today" shows the real count (Europe/Warsaw day).
4. **Given** a campaign, **Then** its page shows enrolled, in progress, finished and stopped (by reason) contacts and messages sent in total and today.

### Edge Cases

- Mailbox removed from a campaign or deleted: its contacts are reassigned at their next step to another campaign mailbox.
- All campaign mailboxes broken or paused: nothing is sent; readiness shows it.
- The worker is down for a while: due messages go out at the next ticks, still within limits and windows (no burst beyond limits).
- Two workers or overlapping ticks never send the same step twice (row locks).

## Requirements *(mandatory)*

- **FR-001** Campaign status: draft, active, paused.
- **FR-002** A tick runs every minute; each mailbox sends at most one message per tick.
- **FR-003** Variant choice per contact and step is deterministic (stable A/B split).
- **FR-004** Sent messages are stored with subject, body, Message-ID, mailbox, step and variant.
- **FR-005** Default unsubscribe texts: PL "Jeśli nie chcesz otrzymywać ode mnie kolejnych wiadomości, kliknij:", EN "If you would rather not hear from me again, click:".
- **FR-006** CLI `send-tick` runs one tick on demand.

## Security Requirements

- **SR-401** Unsubscribe tokens are HMAC-SHA256 signed (key derived from `BETTER_AUTH_SECRET`), compared in constant time, and reveal no database id in clear beyond the enrolment UUID.
- **SR-402** The unsubscribe page and endpoint are the only new public routes; they never show the full address and accept POST only for the change.
- **SR-403** Outbound SMTP and IMAP go through the 002 guard (vetted public IP, TLS, port allowlist, deadlines).
- **SR-404** Headers are built from sanitised values: subjects via `toSubjectLine`, display names stripped of control and bidi characters, addresses validated.
- **SR-405** Stored message bodies are personal data: deleted with the contact (cascade), never logged; logs carry ids and error codes only.
- **SR-406** Sending is idempotent per step under concurrency (row locks, unique step per enrolment).

## Out of Scope

- Reading replies and asynchronous bounces from IMAP (006); statistics dashboards (007); warm-up; open/click tracking.
