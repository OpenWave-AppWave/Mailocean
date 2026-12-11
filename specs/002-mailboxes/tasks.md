---
description: "Task list for feature 002 Mailboxes and Sending Domains"
---

# Tasks: Mailboxes and Sending Domains

## Phase 1: Setup
- [x] T001 Add nodemailer 10.6.6, imapflow 2.12.2, @types/nodemailer after `pnpm audit`; constitution 1.2.0 (MIT-0, 0BSD)
- [x] T002 [P] `.env.example`, compose env: `ENCRYPTION_KEYS` (web, worker), `SPAMHAUS_DQS_KEY` optional; local `.env` key generated without printing
- [x] T003 [P] GreenMail 2.1.8 in `compose.override.yaml` with `INSECURE_MAIL_TEST_HOSTS=greenmail` for web and worker

## Phase 2: Foundational
- [x] T004 [P] `src/lib/secrets.ts` encrypt/decrypt with key ids and AAD + tests (round trip, tamper, wrong AAD, rotation)
- [x] T005 [P] `src/lib/net-guard.ts` resolvePublicHost, port/TLS rules, test-host hook + tests (private ranges, mapped IPv6, rebinding-safe pinning contract)
- [x] T006 [P] `src/lib/mail-discovery.ts` (Microsoft detection, MX map, hosting MX, SRV, caps) + tests with injected resolver
- [x] T007 [P] `src/lib/mail-connection.ts` testSmtp/testImap through the guard, error mapping + tests for mapping
- [x] T008 [P] `src/lib/domain-auth.ts` DKIM keygen, SPF/DKIM/DMARC/blocklist checks, suggested records + tests with injected resolver
- [x] T009 Schema `sending_domain`, `mailbox` (data-model.md) + migration
- [x] T010 `src/lib/mailboxes.ts` data layer (create with domain + DKIM, update, test, pause, delete, list, domain check) + `mailboxes.db.test.ts` (no plaintext at rest, duplicate address, AAD binding)
- [x] T011 `src/lib/rate-limit.ts` per-member fixed window

## Phase 3: US1 Connect a mailbox (P1)
- [x] T012 [US1] Actions discover/create in `src/app/(app)/mailboxes/actions.ts`
- [x] T013 [US1] `src/app/(app)/mailboxes/new/` two-step form (address → proposed settings + password)
- [x] T014 [P] [US1] e2e: add GreenMail mailbox; wrong password; private host and bad port refused; Microsoft refused

## Phase 4: US2 + US3 Manage, limits, signature (P1/P2)
- [x] T015 [US2] List page `src/app/(app)/mailboxes/page.tsx` (status, usage, domain state, actions)
- [x] T016 [US2] Edit page `src/app/(app)/mailboxes/[id]/` (password kept when empty, re-test on change), pause/resume, delete, test now
- [x] T017 [P] [US2] e2e: edit limit/signature, cap enforced, pause/resume, delete

## Phase 5: US4 Health (P1)
- [x] T018 [US4] Worker schedules `mailbox-health` (6 h) and `domain-dns` (daily) in `src/worker/index.ts`
- [x] T019 [US4] Navigation badge with the count of mailboxes needing attention
- [x] T020 [P] [US4] db test: health run marks auth failure; e2e: test-now after password change shows Needs reconnecting

## Phase 6: US5 Domain authentication (P1)
- [x] T021 [US5] Domain page `src/app/(app)/domains/[id]/` with records, copy buttons, check results, DMARC report address
- [x] T022 [P] [US5] e2e: domain page shows DKIM record and check states

## Phase 10: Polish
- [x] T023 Messages pl/en for every string; a11y audit of new pages in both themes/languages
- [x] T050 Security gate; T051 Ponytail review; T052 lint, types, unit, db, full e2e
- [ ] T053 Coolify: `ENCRYPTION_KEYS` runtime-only, deploy after merge, smoke; owner adds a real Gmail mailbox (acceptance)

## Dependencies
Setup → Foundational (T004–T008 parallel) → T009 → T010 → stories in order. E2E needs T003.
