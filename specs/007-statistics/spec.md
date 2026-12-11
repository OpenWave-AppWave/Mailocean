# Feature Specification: 007 Statistics

**Feature branch**: `feature/007-statistics` (stacked on 006)
**Status**: Implemented, PR open

## Goal

The team sees at a glance how outreach performs: how much went out, who answered, how many answers are positive, what bounced and who opted out, per period, campaign, mailbox and A/B variant.

## User stories

1. **Dashboard (P1)**: after sign-in the home page shows the last 7, 30 or 90 days: sent, contacted, replied (and reply rate), positive replies (and rate), bounced (and bounce rate), unsubscribed, a day-by-day chart of sent and replies, and reply categories. A campaign filter narrows everything to one campaign.
2. **Campaign comparison (P1)**: a table of campaigns for the period with the same numbers, linked to each campaign.
3. **Mailbox health (P2)**: a table of mailboxes for the period: sent, replies, bounces, bounce rate; a bounce rate above 5 % is highlighted.
4. **A/B results (P1)**: the campaign page shows every step and variant with sent, replies and reply rate (lifetime).

## Requirements

- FR-701 Periods: 7, 30, 90 days ending today; days follow Europe/Warsaw (the zone used for mailbox limits). Default 30.
- FR-702 Sent = delivered campaign messages (test sends are not stored, so never counted). Contacted = first steps sent. Replied = distinct contacts with a real reply (auto-replies and bounce reports excluded). Positive = replies classified interested, meeting or question. Bounced = SMTP rejections classified as bounce plus bounce reports. Unsubscribed = addresses the system blocked (link or reply), only without a campaign filter.
- FR-703 Rates: reply rate = replied / contacted; positive rate = positive / replied; bounce rate = bounced / sent. Shown as "—" when the denominator is 0.
- FR-704 A reply counts for the variant of the message it answered; without a thread match, the last message sent to that contact before the reply. Only a contact's first reply counts.
- FR-705 The chart has a text alternative (a table available to screen readers) and does not rely on colour alone.
- FR-706 Every number is computed in SQL from existing rows; no new tables, no caching.

## Security

- SR-701 Pages require a member (`requireMember`); inputs (`days`, `campaign`) are validated against fixed values and the UUID pattern.
- SR-702 Statistics show counts and campaign or mailbox names only, no contact data.

## Clarifications

### Session 2026-12-11 (decided while owner away, recommended options)

- Q: Where do statistics live? → A: on the home page (dashboard), plus A/B results on the campaign page; no separate Statistics section.
- Q: Which periods? → A: 7 / 30 / 90 days, no custom ranges.
- Q: Exports (CSV)? → A: not now.
- Q: Opens and clicks? → A: not tracked (no tracking pixels or link rewriting; better deliverability and privacy).

## Accepted risks

- Replies matched by sender address alone (unverified, see 006) count in statistics: real answers in a new thread look the same, and leaving them out would understate reply rates. An outsider could inflate a campaign's numbers, but never stop or block anyone.

## Out of scope

Open/click tracking, CSV export, custom date ranges, per-member statistics, scheduled reports.
