# Feature Specification: 010 CRM

**Feature branch**: `feature/010-crm` (stacked on 009)
**Status**: Implemented, PR open

## Goal

Positive replies turn into deals someone works on. The team sees every lead in a pipeline, knows who owns it, what it is worth and what has to happen next, and finds the whole story of a contact in one place.

## User stories

1. **Pipeline (P1)**:
   - `/crm` shows a board with columns New, In progress, Meeting, Proposal, Won and Lost. Each column shows its count and total value.
   - A card shows the name, company, value, owner and next task, with overdue tasks in red.
   - Cards move by drag and drop, or with the card's stage select (keyboard and screen readers).
   - The filter switches between everyone's leads and mine. A summary line shows open leads, the pipeline value and the value won.
2. **Lead on the contact page (P1)**: stage (or "Not in the pipeline"), owner (active members), value in whole PLN, tasks with a title, due day and assignee (done or reopened with a checkbox), and notes.
3. **Tasks (P1)**: `/crm/tasks` lists open tasks in the groups overdue, today and later, for me or for everyone. The CRM nav item shows how many of my tasks are due today or overdue.
4. **Activity (P2)**: the contact page shows one timeline, newest first, of:
   - campaign sends;
   - answers from MailOcean;
   - replies, auto-replies and bounces;
   - notes;
   - tasks created and done;
   - stage changes, with who made them.
   
   Replies link to the conversation.

## Requirements

- FR-1001 Stages: new, in_progress, meeting, proposal, won and lost. Existing leads keep their stage. Positive AI categories still create "new" leads, and a first answer from MailOcean moves "new" to "in progress". An automatic move never overrides a member's choice.
- FR-1002 Every stage change is recorded with the actor; automatic moves have no actor.
- FR-1003 Owners and assignees must be active members. Values are whole PLN from 0 to 1,000,000,000.
- FR-1004 Due days are calendar days in Europe/Warsaw (YYYY-MM-DD).
- FR-1005 Notes, tasks and history are deleted with the contact (erasure).
- FR-1006 The board replaces the old Leads list under Replies.

## Security

- SR-1001 Every action calls `requireMember` and validates with zod: UUIDs, stage enum, bounded text and value, date format. Member ids are checked against active users.
- SR-1002 Notes and task titles pass `toStorable` and are rendered as text. Calls that bind personal data are wrapped in `withoutQueryValues`.
- SR-1003 The whole team sees every lead (shared pipeline). "Mine" is a filter, not a permission.

## Clarifications

### Session 2026-12-11 (decided while owner away, recommended options)

- Q: CRM scope? → A: a lightweight pipeline inside MailOcean (board, owner, value, tasks, notes, activity). It does not sync with external CRMs.
- Q: Stages? → A: New, In progress, Meeting, Proposal, Won, Lost (fixed, not configurable).
- Q: Currency? → A: PLN only, whole amounts.
- Q: Who sees what? → A: everyone sees everything; "Mine" filters by owner.
- Q: Old Leads list? → A: replaced by the board (the conversation keeps its stage select).

## Out of scope

Configurable stages, several currencies, reminders by email, syncing with HubSpot or Pipedrive, forecasting and won/lost reasons.
