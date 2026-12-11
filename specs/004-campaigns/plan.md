# Implementation Plan: 004 Campaigns

## Summary
Product catalogue, campaign editor (settings, sequence with A/B variants, audience and mailboxes, schedule), preview and readiness, AI draft. No new dependency. Pure modules: `src/lib/template.ts` (render, validate, variables used), `src/lib/ai-draft.ts` (prompt + schema + fetch). Data layer `src/lib/campaigns.ts`. Pages under `src/app/(app)/campaigns/` with tabs Campaigns | Products.

## Constitution check
- No new runtime dependency; OpenAI via `fetch` (key already in env; `OPENAI_MODEL` optional).
- Ponytail: readiness computed, not stored; no versioning of sequences; last save wins.
- Security: SR-301..305; template engine has no evaluation.

## Structure
- Schema: 6 tables (data-model.md) + migration.
- `template.ts` + tests: parsing, fallback, nested spintax, determinism, unknown variable and brace errors, subject CR/LF stripping, `{{` inside values not re-parsed.
- `campaigns.ts` + db tests: product CRUD/uniqueness, sequence diff save, audience count (dedupe, invalid, blocked), readiness, missing-variable counts, cascades on list/mailbox/product delete.
- `ai-draft.ts` + unit test with a fake fetch (schema validation, error mapping, no contact data in payload).
- UI: campaigns list, new, editor page with sections; products list/edit.
- E2E: acceptance scenario (product → campaign → 3 steps + B variant → list + 2 mailboxes (GreenMail) → preview with variables and a warning); readiness; product delete keeps campaign. AI draft e2e not run against the real API (unit-tested with a fake).
