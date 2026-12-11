# Implementation Plan: 003 Contacts

## Summary
Contacts, lists, blocklist and CSV import/export on the existing stack. One new runtime dependency: `papaparse` (client only). Data layer in `src/lib/contacts.ts` (+ pure helpers `src/lib/contact-import.ts` for header guessing, normalisation, address checks, CSV export), pages under `src/app/(app)/contacts/`.

## Technical context
Next.js 16 App Router, Server Actions, Drizzle/Postgres 18, next-intl, shadcn/ui. No worker jobs. No new env vars.

## Constitution check
- Licences: papaparse MIT ✓ (+ `@types/papaparse` MIT, dev).
- Security gate, tests, PL/EN, a11y: planned below.
- Ponytail: no tags, no segments, no background jobs; import is driven by the browser in chunks so no queue is needed; blocklist status computed, not stored.

## Structure
- `src/db/schema.ts`: 5 tables (data-model.md) + migration.
- `src/lib/contact-import.ts` (pure, unit-tested): `normaliseKey`, `guessField(header)`, `decodeCsv(bytes)`, `mergeRows`, `toCsv(rows)` with formula neutralisation, `parseSuppressionLine`.
- `src/lib/email-check.ts`: `checkDomains(domains, dns)` with cache and concurrency 10 (unit-tested with injected resolver).
- `src/lib/contacts.ts`: queries and transactions (db-tested): import chunk upsert, list CRUD, search with pagination, bulk ops, delete with block, suppression add/remove, export rows.
- `src/app/(app)/contacts/`: `page.tsx` (list), `new/`, `[id]/`, `import/`, `lists/`, `blocklist/`, `export/route.ts`, `actions.ts`, sub-navigation.
- Nav: "Contacts" item.

## Risks
- Large imports: 100 chunks × (MX + upsert) ≈ a few minutes at worst; the browser tab must stay open (shown in UI).
- MX lookups from the server for user-supplied domains: DNS only, bounded (SR-205).
