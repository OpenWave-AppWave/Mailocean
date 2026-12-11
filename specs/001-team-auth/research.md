# Research: Team Login

All decisions below are for better-auth **1.7.30** (published 2026-12-07; includes the fixes for every 2026 advisory up to GHSA-fvxx-76fc-893x in 1.7.16), Next.js 16.5.1, drizzle-orm 0.45, PostgreSQL 18.

## D1. Authentication library: better-auth, core only (no admin plugin)

- **Decision**: Use better-auth for sign-in, sign-out, sessions, cookies, origin/CSRF checks and sign-in rate limiting. Team management (create member, invites, temporary password, deactivate, reactivate, events) is our own data-access code in `src/lib/team.ts`, using Drizzle transactions and `hashPassword`/`verifyPassword` from `better-auth/crypto` so hashes stay in better-auth's format.
- **Rationale**: Public sign-up is disabled, which also blocks `auth.api.signUpEmail`. The admin plugin would add role columns and expose `/api/auth/admin/*` HTTP endpoints (ban, set password, impersonate) that any member could call directly, bypassing our rules (not self, not the last active member) and the event log. Own transactions make "change + revoke sessions + record event" atomic (SR-007, SR-009).
- **Alternatives rejected**: admin plugin with a single `member` role and `disabledPaths` (more surface, still role columns); `internalAdapter` methods (undocumented internal API).

## D2. Blocking deactivated members

- **Decision**: `databaseHooks.session.create.before` returns `false` when the user has `deactivatedAt` set, so no session is created; deactivation deletes all sessions in the same transaction; `requireMember()` re-checks `deactivatedAt` on every request.
- **Rationale**: Documented hook (`db/with-hooks.mjs`: `false` aborts creation). Cookie cache stays off, so revocation is immediate (SR-007, SC-003).

## D3. Sign-in path and rate limiting

- **Decision**: The sign-in form calls `authClient.signIn.email` (HTTP `POST /api/auth/sign-in/email`), never `auth.api.signInEmail` from a Server Action, because server-side `auth.api` calls skip the rate limiter. Rate limit: built-in rule `/sign-in/email` 3 per 10 s, memory storage (one web container). The client address header is verified in production by sending spoofed `X-Forwarded-For`/`X-Real-Ip` through Coolify's Traefik (task T055).
- **Rationale**: SR-003, SC-004.

## D4. Passwords

- **Decision**: One `validateNewPassword()` used by every flow that sets a password (CLI, invite accept, temporary password, forced change, own change): 12 to 128 characters, then `isPasswordCompromised` (k-anonymity range query, 5 hex chars of SHA-1). On network failure or a 3 s timeout the check fails open and logs a warning without the password. better-auth's `minPasswordLength`/`maxPasswordLength` are set to the same bounds.
- **Rationale**: SR-001, edge case "breach service unreachable".

## D5. Invite tokens

- **Decision**: 32 random bytes (`crypto.randomBytes`), base64url in the link `/invite/<token>`; only `sha256(token)` is stored (unique). Accept is one statement: `UPDATE invite SET accepted_at = now() ... WHERE token_hash = $1 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now() RETURNING *` inside the transaction that creates the user, so a revoke and an accept cannot both win. A partial unique index allows one open invite per email; creating an invite first revokes that email's expired open invites. Lookup by hash, so no timing side channel on token comparison.
- **Rationale**: SR-005, edge cases on concurrency.

## D6. Last active member

- **Decision**: Deactivation runs in a transaction that takes `pg_advisory_xact_lock(<constant>)`, re-checks that the actor is active, refuses the actor as target, and counts active members other than the target.
- **Rationale**: Two members deactivating each other at the same time would otherwise leave zero active members (FR-007).

## D7. Account events append-only

- **Decision**: `account_event` table plus a trigger that raises on `UPDATE` and `DELETE`.
- **Rationale**: SR-009; cheap and enforced in the database, not by convention.

## D8. Forced password change

- **Decision**: `user.mustChangePassword` (better-auth `additionalFields`, `input: false`). The `(app)` layout and `requireMember()` redirect to `/new-password` while it is set; `/new-password` lives outside `(app)` and only requires a session. Setting the new password verifies it differs from the temporary one (`verifyPassword`), updates the credential account, clears the flag and deletes the member's other sessions in one transaction.

## D9. Route protection

- **Decision**: `src/proxy.ts` does an optimistic cookie check (`getSessionCookie`) and redirects to `/sign-in?next=<path>`; the real check is `requireMember()` in the `(app)` layout, every Server Action and every API route. Public: `/sign-in`, `/invite/*`, `/api/auth/*`, `/api/health`, `/_next/*`, static files. `next` is accepted only when it starts with a single `/` and not `//` or `/\\` (SR-011).

## D10. Cache Components off

- **Decision**: Remove `cacheComponents` and `partialPrefetching` from `next.config.ts`.
- **Rationale**: Every page of this product sits behind sign-in and reads the session and locale; with Cache Components each read must sit behind `<Suspense>` and session helpers cannot run inside `use cache` (better-auth issues #5584, #5613). There is no static content to gain from. Reversible later per route.

## D11. Internationalisation

- **Decision**: next-intl 4.17 without i18n routing (no `/pl` prefixes). Locale order: signed-in member's `user.locale` → `NEXT_LOCALE` cookie → `Accept-Language` (pl or en) → `en`. Messages in `messages/pl.json` and `messages/en.json`. The account switcher writes `user.locale` and the cookie; the sign-in page switcher writes the cookie.
- **Alternatives rejected**: own dictionary helper (plural rules, ICU formatting and date formatting would be re-implemented).

## D12. UI foundation

- **Decision**: shadcn/ui 4.24 (`components.json`, `src/components/ui`), tokens from DESIGN.md mapped in `src/app/globals.css` (`:root` light, `.dark`), Inter via `next/font/google` with `latin-ext`, next-themes 0.4 for system/light/dark without flash. Components: button, input, label, table, badge, dropdown-menu, alert-dialog, sheet, sonner is not used (inline status messages instead).

## D13. CLI and migrations in the image

- **Decision**: `src/cli/index.ts` (`create-member --email --name [--password-stdin]`), `src/db/migrate.ts` and the worker are bundled by one esbuild call (`pnpm build:server`) into `dist/cli.mjs`, `dist/migrate.mjs`, `dist/worker.mjs` and copied into the runtime image with `drizzle/`. The web container runs `node migrate.mjs && exec node server.js`; the worker waits for web to be healthy. A separate one-shot `migrate` service was rejected: Coolify reports an exited service as degraded, and there is a single web container, so migrations cannot race. Interactive password prompt hides input; `--password-stdin` reads one line from stdin for automation. Never from argv.

## D13a. Temporary passwords are generated

- **Decision**: The server generates the temporary password (16 URL-safe characters, 96 bits) and shows it once to the member who set it, instead of asking them to type one.
- **Rationale**: no weak or reused temporary passwords, no breach-check round trip, one less form field; the forced change at next sign-in still applies.

## D14. Schema generation

- **Decision**: `pnpm dlx auth@1.7.30 generate --config src/lib/auth.ts --output src/db/auth-schema.ts` once, committed; app tables in `src/db/schema.ts`; `drizzle-kit generate` produces SQL migrations in `drizzle/`; the append-only trigger and partial unique index go into the generated migration (custom SQL where Drizzle cannot express it).

## Packages added by this feature

| Package | Version | Licence | Why |
|---------|---------|---------|-----|
| better-auth | 1.7.30 | MIT | D1 |
| next-intl | 4.17.x | MIT | D11 |
| next-themes | 0.4.x | MIT | D12 |
| zod | 4.6.x | MIT | input validation in Server Actions and CLI |
| drizzle-kit (dev) | 0.31.x | MIT | D14 |
| shadcn/ui deps (radix-ui, class-variance-authority, clsx, tailwind-merge, lucide-react, tw-animate-css) | per `shadcn init` | MIT/ISC | D12 |
