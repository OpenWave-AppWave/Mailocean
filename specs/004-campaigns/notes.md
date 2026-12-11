# Notes: 004 Campaigns, Sequences and Products

## Result

- Product catalogue (name, description, benefits, link); deleting a product leaves its campaigns without one.
- Campaign editor: settings; sequence of up to 10 steps with delays and up to 5 A/B variants each (stable ids saved by diff); variable picker; inline template errors; AI draft; audience lists and mailboxes with live counts and mailbox state; schedule (days, window, time zone, daily new contacts, business-day delays, stop for the whole company on reply); per-contact preview with highlighted gaps; readiness checklist with missing-value counts.
- Template engine (`src/lib/template.ts`): `{{field|fallback}}` and nested spintax, deterministic per contact/step/variant, linear time, text only.
- AI draft: OpenAI Responses API via `fetch`, strict JSON schema, default model `gpt-6-luna` (owner: newest cheapest; `gpt-6.1-luna` does not exist on the account), `OPENAI_MODEL` overrides; only product and audience text are sent; 10 drafts per member per hour. Verified live: Polish and English drafts with correct variables.

## Shortcuts and accepted risks

- Status is always "Draft"; launch, sending, unsubscribe footer and threading headers come with 005.
- The campaign list computes readiness for every campaign on each visit: fine at internal scale.
- A rate-limited preview shows nothing instead of a message.
- Two members editing the same sequence: last save wins.
- Business days are Mon–Fri without public holidays.

## Security gate

- Semgrep (`p/typescript`, `p/nodejs`, `p/secrets`, `p/owasp-top-ten`, `p/react`): 0 findings. `pnpm audit`: only the accepted esbuild (dev) advisory; no new dependencies.
- Independent review: 0 critical/high, 1 medium, 2 low, 4 info. Fixed:
  - M1 a new step could carry a variant id from another campaign and overwrite it: variant ids must belong to their own kept step, duplicates refused, update filtered by step (DB test).
  - L1 quadratic spintax resolution: one-pass stack parser; preview rate-limited.
  - L2 inherited-property lookup in missing-value counts: `Object.hasOwn`.
  - Found during the review window and fixed before it ended: quadratic variable regex (ReDoS on 10,000 characters), subjects stripped of all line separators, control and bidi characters.
  - Info: OpenAI key only in the web container; I3/I4 accepted.
- Recheck: all pass.
- For 005: clean display names before the From header, HTML-escape values if an HTML part is ever built.
