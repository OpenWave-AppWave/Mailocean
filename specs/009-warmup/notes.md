# Notes: 009 Mailbox warm-up

## Result

- Each mailbox page has a "Warm-up" section:
  - turn warm-up on or off;
  - set the daily maximum (5–40, default 20) and the reply rate (0–50 %, default 30 %);
  - see the health: the day, today's sent count against the quota, the inbox rate over 7 days and spam/missing.
  
  A warning appears when fewer than two mailboxes take part.
- Turning warm-up on sends a probe from the mailbox to its own address, which must turn up over IMAP with the mailbox's login. Changing the login or servers turns warm-up off, so it must prove ownership again.
- The worker's `warmup-tick` runs every 5 minutes (CLI: `warmup-tick [--any-time]`). Each run:
  1. checks arrivals, 3 mailboxes at a time:
     - only exact Message-ID matches are touched;
     - a message in junk moves to INBOX;
     - every found message is marked read and filed in "MailOcean Warmup";
     - at the reply rate, one answer per mailbox per run is sent in the thread.
  2. sends what is due between 07:00 and 20:00 Warsaw, to the least-loaded partner on another domain. The ramp is 2, 4, 6 … up to the maximum. Answers count towards the quota.
- A recipient whose last five warm-up messages never arrived is taken out of warm-up.
- Reply-poll ignores mail from our own mailbox addresses.

## Decisions taken while the owner was away

Only our own mailboxes take part. The ramp is +2 a day up to 20, the reply rate 30 %, the hours 07:00–20:00 every day. Content comes from a phrase library, not AI. Warm-up mail is not filed in Sent.

## Security gate

- security-reviewer and a recheck found no critical or high issues.
- Fixed:
  - M1 address ownership: a probe before enabling, auto-stop after 5 missing, re-verification after a login change;
  - M2 only exact Message-ID matches are touched;
  - M3 answers count towards the quota, one per run, least-loaded partner;
  - L1 lanes and the abort signal;
  - L2 per-mailbox isolation;
  - L3 optimistic reservation;
  - L4 folder detection;
  - N2 the probe has an overall 60 s deadline.
- Accepted:
  - L5: a forged `From:` naming one of our mailboxes is not downloaded by reply-poll. The forger can only hide their own message.
  - A lone mailbox on another domain receives most of the warm-up traffic of its domain-mates; its own sending stays within its quota.
- Semgrep: only the accepted GreenMail TLS bypass in e2e. `pnpm audit`: the known dev-only esbuild advisory.

## Tests

- DB:
  - content has no links and is signed;
  - ramp;
  - no sends at night;
  - partners on other domains, never yourself;
  - spam and inbox placement;
  - answers within the quota, never an answer to an answer;
  - missing after 6 h;
  - restarting the ramp;
  - an unverified address is refused;
  - auto-stop after 5 missing.
- E2E (two GreenMail accounts): enabling warm-up runs the probe; the mailboxes write to each other; everything ends up in "MailOcean Warmup" and the inboxes stay clean; the health shows 100 % in the inbox and 2 sent of 2.
- The reply e2e now waits for the stored reply rather than for its own `reply-poll` run, because the worker's scheduled poll can store it first.
