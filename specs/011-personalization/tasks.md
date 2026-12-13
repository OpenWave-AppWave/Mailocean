# Tasks: 011 Personalization

- [x] T1 Schema and migration 0014: campaign columns, `enrichment`, `enrichment_run`, `personalization`
- [x] T2 [P] Template conditions and `aiLine` in `template.ts` with unit tests
- [x] T3 [P] `web-fetch.ts` (pinned, vetted fetch, redirects, caps, `htmlToText`) with unit tests
- [x] T4 [P] `apify.ts` client and `ai-line.ts` (`writeOpeningLine`, `sanitizeLine`) with unit tests
- [x] T5 `enrichment.ts`: targets, source table, matching and compaction (unit tests), runs and purge
- [x] T6 `personalization.ts`: estimate, requests, list, edit, tick; DB tests with fakes
- [x] T7 Campaign integration: known variables, readiness, preview, send gate and line in `renderStep`; DB tests
- [x] T8 Worker and CLI jobs, `APIFY_TOKEN` in `.env.example` and compose
- [x] T9 UI: personalization section (instruction, sources, estimate and confirm, progress, table), editor help; messages PL/EN
- [x] T10 E2E personalization spec and a11y; designer check at 390/1440 px
- [x] T11 Security gate (reviewer and recheck, Semgrep, audit), notes, AGENTS.md, state, PR
