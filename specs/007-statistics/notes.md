# Notes: 007 Statistics

## Result

- Home page is a dashboard: 7 / 30 / 90 days and a campaign filter; sent (with new contacts), replies (rate of new contacts), positive (rate of replies), bounced (rate of sent, red above 5 %), unsubscribed; paired bar chart by day (SVG, table for screen readers); reply categories; campaigns and mailboxes tables. The old "start with your team" card is now "start with your first campaign" when no campaign exists.
- Campaign page: "Step and variant results" (sent, replies, reply rate, "best" when a variant leads outright).
- `src/lib/stats.ts`: SQL aggregations only, run one at a time (a dashboard load never takes the whole pool); new indexes `reply_campaign_idx`, `reply_received_idx` (migration 0009).

## Decisions taken while the owner was away

Dashboard on the home page; fixed periods; no CSV; no open/click tracking (deliverability, privacy).

## Security gate

- security-reviewer: no critical/high/medium. Lows fixed: pool exhaustion (queries in sequence), missing reply indexes. Accepted: unverified replies count in statistics (spec, Accepted risks).
- Semgrep: only the accepted GreenMail TLS bypass in e2e. `pnpm audit`: the known dev-only esbuild advisory.

## Tests

- DB: totals, rates' inputs, 7/30/90 boundaries, campaign filter, mailbox rows, first-reply attribution with and without thread match, erasure.
- E2E (`replies.spec.ts`): after a send and a reply, the A/B table shows 100 % for step 1 variant A and the filtered dashboard shows the reply, the positive reply and the campaign row. a11y covers `/`.
