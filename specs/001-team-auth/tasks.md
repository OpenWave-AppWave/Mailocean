---
description: "Task list for feature 001 Team Login"
---

# Tasks: Team Login

**Input**: Design documents from `/specs/001-team-auth/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/server-actions.md

**Tests**: Required by the constitution (III) and AQUA: unit tests for branching logic, e2e per user story, a11y audit, route-protection enumeration.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies)
- **[Story]**: US1..US7 from spec.md

## Phase 1: Setup

- [x] T001 Add runtime packages `next-intl`, `next-themes`, `zod` and dev package `drizzle-kit` with pnpm after `pnpm audit` (better-auth@1.7.30 already added) in `package.json`
- [x] T002 Remove `cacheComponents`/`partialPrefetching`, add next-intl plugin in `next.config.ts` (research D10, D11)
- [x] T003 Run `shadcn init` and add button, input, label, table, badge, dropdown-menu, alert-dialog, sheet into `src/components/ui/`, `components.json`, `src/lib/utils.ts`
- [x] T004 [P] Add `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL` to `.env.example`; generate local values in `.env` without printing them
- [x] T005 [P] Add `drizzle.config.ts` and scripts `db:generate`, `db:migrate`, `build:server`, `cli` in `package.json`

## Phase 2: Foundational (blocks all stories)

- [x] T006 Configure better-auth in `src/lib/auth.ts`: drizzleAdapter(pg), emailAndPassword {enabled, disableSignUp, min 12, max 128}, session {expiresIn 7d, updateAge 1d}, rateLimit customRules `/sign-in/email` 3/10 s, user.additionalFields (data-model.md `user.locale`, `user.mustChangePassword`, `user.deactivatedAt`, `user.lastSignInAt`, all `input: false`), databaseHooks session.create.before (block `user.deactivatedAt`) and .after (`user.lastSignInAt`), nextCookies(); refuse to start in production without `BETTER_AUTH_SECRET` (SR-012)
- [x] T007 Generate `src/db/auth-schema.ts` with `pnpm dlx auth@1.7.30 generate`; write `src/db/schema.ts` with `invite` (data-model.md `invite.*`) and `account_event` (data-model.md `account_event.*`)
- [x] T008 Generate the first migration in `drizzle/` and add custom SQL: partial unique index on `invite.email` where open, `account_event.type` check, append-only trigger on `account_event`
- [x] T009 [P] `src/db/migrate.ts` (drizzle migrator, exits non-zero on failure) bundled to `dist/migrate.mjs`
- [x] T010 [P] `src/lib/passwords.ts` validateNewPassword (12..128, isPasswordCompromised with 3 s timeout, fail-open with warning) + `src/lib/passwords.test.ts`
- [x] T011 [P] `src/lib/tokens.ts` createInviteToken/hashInviteToken (32 bytes base64url, sha256 hex) + `src/lib/tokens.test.ts`
- [x] T012 [P] `src/lib/redirects.ts` safeNext (single leading `/`, rejects `//`, `/\`, schemes) + `src/lib/redirects.test.ts`
- [x] T013 [P] `src/lib/locale.ts` pickLocale(userLocale, cookie, acceptLanguage) + `src/lib/locale.test.ts`; `src/i18n/request.ts`; `messages/pl.json`, `messages/en.json` skeleton
- [x] T014 `src/lib/session.ts`: request-cached getSession, requireMember({ allowMustChange }) redirecting to `/sign-in` or `/new-password`, re-checking `user.deactivatedAt`
- [x] T015 `src/app/api/auth/[...all]/route.ts` (toNextJsHandler) and `src/proxy.ts` optimistic cookie redirect with public list from FR-011
- [x] T016 Design foundation: DESIGN.md tokens in `src/app/globals.css` (light `:root`, `.dark`, glass levels, solid fallback for reduced transparency, reduced motion), Inter via next/font with latin-ext in `src/app/layout.tsx`, next-themes provider, NextIntlClientProvider
- [x] T017 Compose and image: migrations in the web CMD, worker depends on healthy web; build `dist/cli.mjs` + `dist/migrate.mjs` and copy `drizzle/` in `Dockerfile`; auth env for `web`

**Checkpoint**: stack starts, migrations apply, `/sign-in` renders, unit tests green.

## Phase 3: US2 Bootstrap the first account (P1)

**Goal**: operator creates the first member from the container. **Independent test**: CLI creates a member who can sign in.

- [x] T018 [US2] `src/lib/team.ts` createMember(email, name, password, actorId|null) in one transaction: user (emailVerified true) + credential account (hashPassword) + `member_created` event; `email_taken` on unique violation
- [x] T019 [US2] `src/cli/index.ts` create-member with hidden double prompt or `--password-stdin`, exit codes 0/1/2, bundled to `dist/cli.mjs`
- [x] T020 [US2] `e2e/global-setup.ts` seeds a unique member per run through `docker compose exec -T web node cli.mjs create-member --password-stdin`

## Phase 4: US1 Sign in and sign out (P1) 🎯 MVP

**Goal**: members sign in/out, everything else protected. **Independent test**: seeded member signs in, sees shell, signs out; protected routes redirect.

- [x] T021 [US1] `src/lib/auth-client.ts` and `src/app/sign-in/page.tsx` + client form: authClient.signIn.email, generic error mapping (SR-004), 429 message with retry seconds, redirect to safeNext, locale switcher
- [x] T022 [US1] `src/app/(app)/layout.tsx` calling requireMember, `src/app/(app)/page.tsx` home with empty state
- [x] T023 [P] [US1] `e2e/auth.spec.ts`: sign in, wrong password generic message, redirect back to `next`, open-redirect attempt falls back to `/`, sign out ends session
- [x] T024 [P] [US1] `e2e/protection.spec.ts`: every app route and Server Action endpoint without session → sign-in/401; public list reachable (SC-002)

## Phase 5: US7 Application shell and design system (P1)

**Goal**: shell per DESIGN.md. **Independent test**: shell at 390/1440 px, light/dark, keyboard, axe clean.

- [x] T025 [US7] `src/components/app-shell.tsx` (sidebar Panel, top bar Float, mobile Sheet nav, wordmark), `src/components/theme-toggle.tsx`, `src/components/account-menu.tsx` (sign out)
- [x] T026 [US7] Extend `e2e/a11y.spec.ts` to audit sign-in, invite, new-password, home, team, account in light and dark and both languages (SC-005)
- [x] T027 [US7] Designer review: browser check at 390 px and 1440 px, both themes; finding: no icon rail between md and lg (full sidebar instead) — accepted for v1

## Phase 6: US3 Invite a teammate (P1)

**Goal**: one-time invites. **Independent test**: A invites B, B accepts and is signed in, link dead afterwards.

- [x] T028 [US3] `src/lib/team.ts` createInvite (revoke expired open, insert, event; `already_member`, `invite_open`), revokeInvite, acceptInvite (atomic consume + createMember in one tx; `invite_invalid`), getOpenInvite(tokenHash) for the page
- [x] T029 [US3] `src/app/(app)/team/page.tsx` + `actions.ts`: invite form, link shown once with copy button, open invites list with revoke
- [x] T030 [US3] `src/app/invite/[token]/page.tsx` + `actions.ts`: invalid/expired view, signed-in-as-someone-else view, accept form (email fixed), then client sign-in with the new credentials
- [x] T031 [P] [US3] `e2e/invite.spec.ts`: full invite flow, reuse refused, revoked refused, duplicate email refused, existing member refused

## Phase 7: US4 Temporary password (P2)

- [x] T032 [US4] `src/lib/team.ts` setTemporaryPassword (generated 16-char password; tx: hash, mustChangePassword, delete target sessions, event; `self`, `inactive`)
- [x] T033 [US4] Team page action + dialog; `src/app/new-password/page.tsx` + `actions.ts` setNewPassword (differs from temporary, clear flag, delete other sessions)
- [x] T034 [P] [US4] `e2e/team.spec.ts` temporary-password case: target session dies, forced change, event listed

## Phase 8: US5 Deactivate and reactivate (P2)

- [x] T035 [US5] `src/lib/team.ts` deactivateMember (advisory lock, actor active, not self, not last active, delete sessions, revoke their open invites, event) and reactivateMember (event)
- [x] T036 [US5] Team page members table with status, last sign-in, actions behind alert-dialog; recent events list (FR-009)
- [x] T037 [P] [US5] `e2e/team.spec.ts` deactivate case: open session dies, sign-in refused with generic message, self-deactivation not offered and refused by action, reactivate works

## Phase 9: US6 Own account (P2)

- [x] T038 [US6] `src/app/(app)/account/page.tsx` + `actions.ts`: updateProfile, changePassword (verify current, delete other sessions), setLocale (user.locale + cookie)
- [x] T039 [P] [US6] `e2e/account.spec.ts`: change password then sign in with new one; language switch persists after reload and new session

## Phase 10: Polish & cross-cutting

- [x] T040 [P] Rate-limit e2e `e2e/rate-limit.spec.ts` (4th attempt within 10 s refused) (SC-004 local)
- [x] T041 Translate every string in `messages/pl.json` and `messages/en.json`; no hard-coded UI text left
- [x] T042 [P] README: first-member command, env vars; `.aqua/state.json` commands unchanged or updated
- [x] T050 Security gate: differential-review, semgrep, security review, pnpm audit + licences; fix high/critical
- [x] T051 Ponytail review of the diff; remove excess
- [x] T052 Lint, typecheck, unit, smoke, full e2e (full suite is required before the production deploy)
- [ ] T053 Coolify: set BETTER_AUTH_SECRET/URL, deploy from the merged main, verify `/sign-in` and health; measure sign-in latency over 20 attempts spaced past the rate limit (SC-006, p95 < 1 s)
- [ ] T055 Production rate-limit check with spoofed `X-Forwarded-For`/`X-Real-Ip` (SC-004, SR-003)

## Dependencies & Execution Order

- Phase 1 → Phase 2 → US2 → US1 → US7 → US3 → US4 → US5 → US6 → Polish.
- US2 before US1 because e2e for US1 needs a seeded member.
- US4/US5 share `team.ts` and the Team page with US3; they run sequentially.

## Parallel Opportunities

- T004, T005 in parallel with T003.
- T009–T013 in parallel (separate files).
- E2E specs marked [P] in parallel with the next story's implementation.

## Implementation Strategy

MVP = Phases 1–4 (CLI + sign-in + protection). Then shell, invites, recovery, deactivation, account. Each story's e2e spec runs before the story is considered done. The full e2e suite runs at the end because this feature is deployed to production (testing cadence: always before a production deploy); afterwards `features.largeSinceE2E` resets to 0.
