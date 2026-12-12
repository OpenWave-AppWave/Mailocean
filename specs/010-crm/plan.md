# Plan: 010

- Schema (migration 0012): new stages in `LEAD_STATUSES` and the check constraint, `contact.lead_owner_id` and `lead_value` (with a check), `contact_note`, `lead_task` (due day as text with a check), `lead_event`.
- `src/lib/crm.ts`: `setLeadStage` (transaction plus event), `advanceLead` (conditional automatic move), `setLeadDetails`, `addNote`, `addTask`, `setTaskDone`, `leadBoard`, `openTasks`, `dueTaskCount`, `leadDetails` (timeline), `activeMembers`, `todayIn`.
- `replies.ts` and `member-reply.ts` use `advanceLead`; `listLeads` and `setLeadStatus` are removed, and so is `/inbox/leads`.
- UI: `/crm` (board with DnD and a select fallback, `useOptimistic`), `/crm/tasks`, the lead panel and activity on the contact page, and the CRM nav item with a due badge.
- Tests: DB (stages and events, automatic moves, owner and value, board filter and next due, validation, due count, timeline order, erasure); e2e (contact → lead → task → note → drag → select → task done → activity; the reply flow lands in "In progress"); a11y for `/crm` and `/crm/tasks`.
