# 023 Speed, nicer filters, system mail design, invites by email

## Why (owner, 2026-12-15)

- "Optimise and speed up things like this": slow pages and actions that block the page.
- "Nicer filter selects".
- "Nice emails": the owner chose system mail only (reset, SMTP test); campaign mail stays plain text for deliverability.
- "Inviting to MailOcean by email".
- Production bug found on the way: warm-up never started on home.pl mailboxes (shipped as a hotfix on `main`, 8979ea2).

## What was measured

Local stack with the e2e data (246 campaigns, 438 mailboxes): the dashboard, Replies and Campaigns pages took 0.7–1.2 s and ran about 1,800 SQL queries each, because every visit computed full readiness (about 7 queries) for every campaign just to fill a campaign menu. Other pages ran 5–35 queries and answered in 30–200 ms.

## Decisions (made without asking)

1. Campaign menus use `campaignNames()` (one query). The campaigns page counts all audiences in one grouped query and checks readiness only for drafts (launched campaigns were ready when they started; their column shows "—").
2. Server Actions that wait on the network (AI, SMTP/IMAP, DNS, Apollo, HubSpot, contact import chunks) are called through `/api/run/<name>` (`runLong`), outside Next.js's per-tab Server Action queue. One allowlist (`src/app/api/run/registry.ts`); the actions stay as they are (requireMember, zod). The 022 mailbox routes are folded into this mechanism.
3. Filter selects: custom chevron, hover and focus states for every `NativeSelect` (and the language switcher); in live filter forms a select or search box that narrows the view is marked in mint (DESIGN.md: mint = selected).
4. System mail: HTML part (logo inline by Content-ID, card, ink button that turns mint in dark mode, the link written out, plain-text part kept). Escaped text only.
5. Invites: with System mail set up, "Send invite" emails the link (rate limited, 20 an hour per member); the link is still shown on the page.

## Security requirements

- SR-2301 `/api/run` accepts only same-origin requests from an active member, only names in the allowlist (own properties), a JSON array body up to 3 MB; each action keeps its own `requireMember()` and validation.
- SR-2302 System mail HTML is built from escaped text; the invite subject is sent through nodemailer (header encoding), inviter names come from the member's profile.
- SR-2303 Invite mail is capped per member; mail failures are logged by code only.
