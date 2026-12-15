# 022 Mailbox list filters, quick warm-up, faster and non-blocking mailbox work

## Why

The owner (2026-12-15): the mailbox list needs filters and a quick way to turn warm-up on; adding mailboxes and checking them takes very long, and while an action runs nothing else on the page can be clicked.

Causes found in the code:
- Server Actions run one at a time per tab (Next.js action queue). A bulk import (connection test per row) and "Test now" (up to 20 s) held up every other action; the import's "two at a time" actually ran one at a time.
- Turning warm-up on sends a probe to the mailbox itself and waits for it over IMAP for up to 60 s, inside the request (also once per row of an import with warm-up).
- Every imported row re-rendered the whole layout (`revalidatePath`) and waited for its domain's DNS check.

## Decisions (made without asking, as the smallest complete fix)

1. Long mailbox work runs in route handlers called with `fetch` (bulk import row, "Test now"), outside the Server Action queue. Same-origin only, same session checks as `requireMember`.
2. Warm-up starts are queued: the member's click only records the request; the worker (`warmup-start`, every minute, five probes at a time) proves the address and switches warm-up on, or records why not. Turning off is immediate.
3. Import: four rows at a time, no re-render per row, DNS answers cached per domain for 10 minutes (real answers only), the domain DNS check runs in the background.
4. Mailbox list: live filters (search, status, warm-up, provider, domain), selection with bulk "Turn warm-up on/off", "Pause", "Resume", and a one-click warm-up switch per row. Rows that are starting show "Starting…" and the page refreshes itself until they finish.
5. Background health check: ten mailboxes at a time instead of five.

## Security requirements

- SR-2201 Route handlers accept only same-origin requests (Origin = `BETTER_AUTH_URL`) from an active member who need not change their password; rate limits unchanged in spirit (import 60/min and 250/h per member, tests 10/min).
- SR-2202 Warm-up still starts only after the ownership probe; a stop, a new request or a login change during the probe wins over its result.
- SR-2203 Connections still go through `resolvePublicHost` + `assertMailPort`; no password or personal data in responses or logs.

## Out of scope

Bulk "Test now", saved filter views, import progress that survives leaving the page (rows already sent are still saved).
