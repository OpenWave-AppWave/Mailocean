# Contracts: Team Login

All Server Actions return `{ ok: true, ... } | { ok: false, error: <code> }`; error codes map to translated messages. Every action except `acceptInvite` starts with `requireMember()`; it throws a redirect to `/sign-in` without a valid session of an active member and to `/new-password` while `mustChangePassword` is set (except `setNewPassword`).

## HTTP (better-auth, `src/app/api/auth/[...all]/route.ts`)

| Method | Path | Used by | Notes |
|--------|------|---------|-------|
| POST | /api/auth/sign-in/email | sign-in form | rate limited 3/10 s; failures → generic message |
| POST | /api/auth/sign-out | account menu | |
| GET | /api/auth/get-session | client (unused at first) | |
| POST | /api/auth/sign-up/email | — | disabled (`disableSignUp`) → error |

## Server Actions

| Action | Input | Errors | Effects |
|--------|-------|--------|---------|
| `createInvite` | email | `invalid_email`, `already_member`, `invite_open` | inserts invite + event; returns `{ link, expiresAt }` once |
| `revokeInvite` | inviteId | `not_found` | sets revokedAt/By + event |
| `acceptInvite` | token, name, password | `invite_invalid`, `signed_in`, `password_too_short`, `password_too_long`, `password_compromised`, `invalid_name` | tx: consume invite, create user + credential account, event; then sign-in through the client with the new credentials |
| `setTemporaryPassword` | userId | `not_found`, `self`, `inactive` | generates a 16-character password, returns it once; tx: new hash, mustChangePassword=true, delete target sessions, event |
| `deactivateMember` | userId | `not_found`, `self`, `last_active` | tx (advisory lock): deactivatedAt=now(), delete sessions, revoke invites they created, event |
| `reactivateMember` | userId | `not_found` | tx: deactivatedAt=null, event |
| `updateProfile` | name | `invalid_name` | user.name |
| `changePassword` | currentPassword, newPassword | `wrong_password`, password errors | tx: verify current, new hash, delete other sessions |
| `setLocale` | locale (`pl`/`en`) | `invalid_locale` | user.locale (if signed in) + NEXT_LOCALE cookie |
| `setNewPassword` | password | `same_as_temporary`, password errors | tx: new hash, mustChangePassword=false, delete other sessions |

## CLI (`node cli.mjs` in the image, `pnpm cli` locally)

```
create-member --email <email> --name <name> [--password-stdin]
```
Prompts twice for the password with hidden input unless `--password-stdin`. Exit codes: 0 created, 1 validation error (message on stderr), 2 email taken. Records `member_created` with actor null.

## Public pages

`/sign-in?next=<relative path>`, `/invite/<token>`; everything else under the `(app)` group and `/new-password` requires a session.
