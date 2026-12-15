# 024 Statistics panels: overall, per campaign, per mailbox

## Owner's answers (2026-12-15)

1. Three views with the same blocks and period filter: the dashboard (everything), a campaign's "Statistics" tab, a mailbox's "Statistics" tab.
2. Period: 7 / 30 / 90 days or a custom range, compared with the period of the same length before (arrows with %).
3. Metrics: funnel (in campaigns → first email → replied → positive → meeting or later → won, with value), deliverability (hard and soft bounces, failed sends, opt-outs, warm-up inbox vs spam), steps and A/B variants with a winner only when statistically significant, timing (weekday × hour heatmap, median time to the first reply), team members, segments (industry, country, source, job title).
4. Charts: bars over time with series to switch on and off (sent, replies, bounces), by day or by week for long ranges; sparklines in campaign and mailbox tables.
5. Alerts on the panels: bounce rate above 3% (overall and per mailbox), warm-up spam share above 20%, reply rate halved compared with the period before; "Pause mailbox" next to mailbox alerts.
6. CSV export of every table.

## Decisions (made without asking)

- Spam complaints are not counted: most providers do not report them to senders (said on the panel).
- Hard bounce: a send-time rejection or a bounce report with a permanent or unknown status; soft: a temporary status.
- Team: sends and replies count for the member who created the campaign; answers for the member who wrote them; wins (and value) for the lead owner.
- A/B winner: best reply rate in a step, at least 30 sends per variant, two-proportion z-test p < 0.05 against every other variant.
- Segments: the 8 groups with most new contacts, the rest as "other or unknown"; source = Apollo, Google Maps, CSV import or added by hand.
- Thresholds for alerts need a minimum sample (50 sends overall, 30 per mailbox, 10 warm-up arrivals, 50 new contacts in both periods).
- The A/B table moved from the campaign page to its Statistics tab; the dashboard's campaign filter is replaced by the campaign's own tab.

## Security requirements

- SR-2401 Statistics show counts, names of campaigns, mailboxes and members, and segment groups only; no contact addresses or message text, also in CSV.
- SR-2402 All values in SQL are bound parameters; ranges are at most a year and in the past; table outputs are capped.
- SR-2403 CSV cells that start with = + - @ are neutralised; exports are rate limited per member.
