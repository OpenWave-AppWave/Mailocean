# Notes: 010 CRM

## Result

- **`/crm` pipeline:**
  - columns New, In progress, Meeting, Proposal, Won and Lost, with counts and value computed in SQL over all leads;
  - cards show the name, company, value, owner and next task, with overdue tasks in red;
  - cards move by drag and drop, or with the card's stage select ("Not in the pipeline" removes the card); moves show at once through `useOptimistic`;
  - filter "Everyone" or "Mine", and a summary of open leads, pipeline value and value won;
  - long columns scroll on their own, and a notice appears past 1,000 cards.
- **`/crm/tasks`:** open tasks grouped as overdue, today and later, for me or everyone, ticked off with a checkbox. The CRM nav item shows my tasks due today or earlier.
- **Contact page:**
  - lead panel: stage, owner, value in PLN, tasks (title, due day, assignee) and notes;
  - activity timeline: campaign sends, answers, replies, notes, tasks and stage changes, with who made them.
  
  The old list of replies from the contact is folded into the timeline.
- `lead_event` records every stage change. Automatic moves still happen (AI category → "new", a first answer → "in progress") but never override a member's choice, and never bring back a contact whose latest member decision removed it.
- Removed: `/inbox/leads` and the Replies tabs (`listLeads`, `setLeadStatus`, `contactReplies`). Lead logic lives in `src/lib/crm.ts`.
- Migrations 0012 and 0013.

## Decisions taken while the owner was away

Lightweight built-in pipeline with no external CRM sync. Fixed stages. PLN only, whole amounts. Everyone sees everything ("Mine" is a filter). The board replaces the Leads list.

## Security gate

- security-reviewer and a recheck found no critical or high issues.
- Fixed:
  - editing a lead with a deactivated owner;
  - `advanceLead` and `setLeadDetails` now run in transactions (the latter with a row lock);
  - totals in SQL plus the limit notice;
  - exact due-day validation within now−1 to now+5 years;
  - automation respects the latest member removal;
  - drops only of cards from the board;
  - a stage check on `lead_event` (0013);
  - failure messages for refused moves.
- Accepted: migration 0012 validates its check constraint and builds its index while holding a lock on `contact`. That is negligible at this tool's size. Future migrations on large tables should use `NOT VALID` / `CONCURRENTLY`.
- Semgrep: only the accepted GreenMail TLS bypass in e2e. `pnpm audit`: the known dev-only esbuild advisory.

## Tests

- DB:
  - stage history;
  - automatic moves vs member choices, including the latest decision winning;
  - owner and value with the owner filter and next due day;
  - validation (impossible days, deactivated assignee);
  - the due-task count;
  - timeline order;
  - erasure cascades;
  - SQL totals.
- E2E:
  - contact → lead → owner and value → task → note → nav badge → drag to Meeting → select to Proposal → task done → activity;
  - the reply flow lands the lead in "In progress";
  - a11y on `/crm` and `/crm/tasks`.
