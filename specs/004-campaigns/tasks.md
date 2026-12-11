# Tasks: 004 Campaigns

## Foundation
- [x] T001 Schema: product, campaign, campaign_list, campaign_mailbox, campaign_step, campaign_variant + migration
- [x] T002 [P] `src/lib/template.ts` + unit tests
- [x] T003 [P] `src/lib/ai-draft.ts` + unit tests (fake fetch)
- [x] T004 `src/lib/campaigns.ts` data layer + `campaigns.db.test.ts`

## US1 Products
- [x] T005 Products list and form, delete with confirmation

## US2–US4 Campaign editor
- [x] T006 Campaign list and creation
- [x] T007 Settings section
- [x] T008 Sequence editor (steps, delays, variants, variable picker, inline template errors, AI draft)
- [x] T009 Audience and mailboxes section with counts and mailbox state
- [x] T010 Schedule section
- [x] T011 Preview (contact search, mailbox choice, rendered steps, missing-value highlight) and readiness checklist

## Polish
- [x] T012 Nav item, tabs, PL/EN messages, a11y audit of new pages
- [x] T013 [P] e2e: acceptance scenario, readiness, product delete keeps campaign
- [x] T050 Security gate; T051 Ponytail review; T052 lint, types, unit, db, smoke, feature e2e; full e2e (2 of 3 → deferred unless queue empties)
