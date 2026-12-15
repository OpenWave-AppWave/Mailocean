# 021 Assigning mailboxes to campaigns, and password reset by email

## Why

With dozens of mailboxes (bulk import, feature 018) a list of checkboxes in the campaign is hard to use, and there is no way to see or change a mailbox's campaigns from the mailbox itself. Members who forget their password depend on a teammate setting a temporary one; the owner wants a "forgot password" link that sends a reset email over SMTP.

## Decisions (owner's answers, 2026-12-15)

1. **"Assign a mailbox to a campaign"** means a better picker with many mailboxes: search, select all/none, a whole-domain checkbox, the resulting daily capacity, plus a Campaigns section on the mailbox page (add to a campaign, take out).
2. **Reset emails go through a separate SMTP server** set in Integrations (host, port, login, password, sender address and name), not through a cold-email mailbox.

Fixed without asking: the link works once for 1 hour; a new request replaces the previous link; any password change ends open links; deactivated members get nothing; the reset ends every session and signs the member in; without a configured server the sign-in page hides the link and the reset page tells the member to ask a teammate.

## Behaviour

- Campaign → Recipients and mailboxes: search by address or name, "Select all/shown", "Select none/Unselect shown", mailboxes grouped by domain with a tri-state "Whole domain" checkbox, "N mailboxes selected · up to X emails a day" (working mailboxes only). Up to 1000 mailboxes per campaign.
- Mailbox page → Campaigns: the campaigns it sends for (with status) and a select to add it to another; removing works like unticking it in the campaign.
- Integrations → System mail (SMTP): "Test and save" logs in first; an empty password keeps the saved one only for the same host and login; "Send me a test"; "Remove".
- Sign-in → "Forgot your password?" → email → the same answer for every address. The lookup, the link and the mail happen after the response. The mail is in the language of the page the request came from.
- `/reset-password/<token>`: new password twice (12–128 chars, breach check), then signed in.

## Security requirements

- SR-2101 No account enumeration: identical answer and timing for members, non-members and deactivated members.
- SR-2102 Tokens: 256-bit random, only SHA-256 stored, one open link per member, 1 hour, single use (consumed atomically), ended by any password change; reset pages send no Referer.
- SR-2103 Reset ends every session of the member and is recorded in the team history (request and reset).
- SR-2104 Mail flooding is capped: 5 requests per visitor address per 15 min, 3 mails per address per hour (silently), 100 requests per hour overall.
- SR-2105 The SMTP server goes through `resolvePublicHost` + `assertMailPort` (465/587, public addresses) with certificate checks; its password is encrypted (AAD `app_setting:system_smtp:password`), never returned to the browser or logged, and never sent to another host or login.
- SR-2106 Header-safe sender name and address (no control characters); the link is built from `BETTER_AUTH_URL`, never from request headers.

## Out of scope

Sending invites by email, HTML reset mail, per-member mail language, mailbox tags or groups.
