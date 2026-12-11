# Plan: 007 Statistics

- `src/lib/stats.ts`: `dashboard(days, campaignId?, now)` (totals, categories, daily series, per-campaign rows, per-mailbox rows) and `variantStats(campaignId)`. Grouped selects with `count(*) filter (…)`; days via `to_char(ts at time zone 'UTC' at time zone 'Europe/Warsaw', 'YYYY-MM-DD')`.
- Home page `src/app/(app)/page.tsx`: period and campaign filter (GET form), KPI tiles, SVG bar chart (`src/components/day-chart.tsx`) with an sr-only table, categories, campaign and mailbox tables. The empty state stays for a team that has sent nothing.
- Campaign page: "A/B results" section from `variantStats`.
- Tests: `src/lib/stats.db.test.ts` (counts, rates inputs, attribution, period edge, campaign filter); e2e: dashboard and A/B section after a send and reply (extends `e2e/replies.spec.ts`); a11y covers `/`.
