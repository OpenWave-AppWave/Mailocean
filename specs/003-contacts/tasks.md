# Tasks: 003 Contacts

## Phase 1: Setup
- [x] T001 Install `papaparse` 5.7.1 + `@types/papaparse` (dev) after `pnpm audit`

## Phase 2: Foundation
- [x] T002 Schema `contact_list`, `contact`, `contact_list_member`, `contact_import`, `suppression` + migration
- [x] T003 [P] `src/lib/contact-import.ts` pure helpers + unit tests (header guessing PL/EN, key normalisation, Windows-1250/UTF-8 decoding, row merge, CSV export neutralisation, suppression line parsing)
- [x] T004 [P] `src/lib/email-check.ts` MX/A/null-MX logic, timeout → valid, cache, concurrency + unit tests
- [x] T005 `src/lib/contacts.ts` data layer + `contacts.db.test.ts` (fill rule, xmax insert/update counts, in-chunk merge, blocked skip, import cap, list name uniqueness, delete + block, search/filter/pagination, blocked derivation)

## Phase 3: US1 Import
- [x] T006 Actions start/chunk/finish
- [x] T007 Import page: file → decode → parse → mapping → preview → progress → summary
- [x] T008 [P] e2e: Windows-1250 semicolon fixture with Polish names, mapping guessed, summary counts and skipped reasons, list contents

## Phase 4: US2/US3 Contacts and lists
- [x] T009 Contacts page: search, list filter, status, pagination, selection + bulk actions
- [x] T010 Contact new/edit pages with custom fields; delete with "also block"
- [x] T011 Lists page: create, rename, delete with counts
- [x] T012 [P] e2e: manual add + duplicate refused, edit, bulk add to list / remove, list rename/delete keeps contacts

## Phase 5: US4/US5 Blocklist and export
- [x] T013 Blocklist page: paste/file add, remove, search
- [x] T014 Export route with BOM, `;`, neutralisation, logging
- [x] T015 [P] e2e: blocklist entry → import skips, contact shows blocked; export downloads and contains neutralised formula cell

## Phase 6: Polish
- [x] T016 Nav item and sub-navigation; PL/EN messages; a11y audit of new pages (light/dark × PL/EN)
- [x] T050 Security gate; T051 Ponytail review; T052 lint, types, unit, db, smoke, feature e2e (full e2e deferred, 1 of 3 unless queue empties)
