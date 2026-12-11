# Feature notes: Team Login

## Security gate (2026-12-11)

Checks: independent security review of `git diff main...HEAD` (differential-review approach), Semgrep (p/typescript, p/nextjs, p/secrets, p/owasp-top-ten, p/javascript, p/react, p/dockerfile, p/docker-compose, p/sql-injection: 0 findings, 72 files), `pnpm audit`.

| ID | Severity | Finding | Decision |
|----|----------|---------|----------|
| F1 | High | `safeNext` accepted `/.//evil.example` (dot segments normalise to a protocol-relative URL) | Fixed: the normalised result is checked; unit + e2e cases for `/.//`, `/..//`, `/%2e//`, tab |
| F2 | Medium | Rate-limit client address: multi-value `X-Forwarded-For` fell into one shared bucket, single value trusted as-is | Fixed: `trustedProxies` switches to right-to-left parsing; production spoof test T055 |
| F3 | Medium | better-auth HTTP endpoints (change-password, update-user, list-sessions, …) bypassed the app's rules | Fixed: `disabledPaths`; e2e asserts 404 |
| F4 | Low | Actor not re-checked inside some transactions | Fixed: `actorIsActive` (`SELECT … FOR SHARE`) in every mutating team function |
| F5 | Low | Auto-revoked invites not logged; events showed mutable names only | Fixed: `invite_revoked` events on deactivation; emails shown next to names |
| F6 | Low | Drizzle errors embed query parameters (hashes, DB session tokens) in logs | CLI fixed (prints cause only). Server logs accepted: values are scrypt hashes and unsigned DB tokens unusable without `BETTER_AUTH_SECRET`; revisit when structured logging (pino) arrives |
| F7 | Low | No rate limit on password checks in Server Actions; breach check ran before the invite token check | Token now checked first. Own-password-change limit accepted for v1: needs a valid session, scrypt cost per attempt |
| F8 | Low | No anti-framing headers | Fixed: CSP `frame-ancestors 'none'`, `X-Frame-Options`, `Referrer-Policy`, `nosniff` |
| N1 | Low | Re-check found a possible deadlock between temporary password and deactivation (row locks taken in opposite order) | Fixed: temporary password takes the member-status advisory lock first; DB test for the cross case |

Accepted advisory: GHSA-67mh-4wv8-2f99 (esbuild ≤ 0.24 dev server) via drizzle-kit, dev-only; the esbuild dev server is never started.

## Design review

Checked in a browser at 390 px and 1440 px, light and dark, Polish and English; axe WCAG 2.1 AA clean on every page of the feature. Deviation from DESIGN.md: no icon rail between `md` and `lg` (the full sidebar shows from `md`); revisit when navigation grows.

## Tests

Unit 23, data-layer (Postgres) 10, e2e 27 (smoke, protection, auth, invites, team actions, account, rate limit, axe in 4 theme/language variants).

## Production verification (2026-12-11, commit 6b52fa3)

- Deployed through Coolify; migrations applied at web start; worker started after web was healthy.
- Smoke against https://mailocean.appwave.dev: 2/2. `/team` without a session → 307 to `/sign-in?next=%2Fteam`; security headers present; `/api/auth/change-password`, `/update-user`, `/list-sessions`, `/sign-up/email` → 404.
- T055: four sign-in attempts within 10 s with spoofed single-value, multi-value and absent `X-Forwarded-For` → 401, 401, 401, 429 in every case; no "could not determine a client IP" warning in the web log, so each client has its own bucket.
- SC-006: 12 sign-in requests spaced past the limit: median 0.16 s, max 0.20 s.
