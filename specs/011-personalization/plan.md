# Plan: 011 Personalization

## Data model (migration 0014)

- `campaign.personalization_prompt` (text, null: use the default). `campaign.personalization_sources` (text[], default `{website}`).
- `enrichment`: one row per contact and source.
  - Primary key `(contact_id, source)`. `contact_id` cascades on delete.
  - `source` is one of `website`, `linkedin_person`, `linkedin_company`, `linkedin_posts`, `google_maps`.
  - `status`:
    - `queued`: waiting for an Apify run;
    - `running`;
    - `ok`;
    - `empty`: nothing to fetch or nothing found;
    - `failed`.
  - `target` is the URL, slug or query. `data` is jsonb with compact text, capped at 8 KB.
  - Also: `run_id` (references `enrichment_run`), `fetched_at`.
- `enrichment_run`:
  - `id`, `source`, `apify_run_id`, `dataset_id`;
  - `status`: `running`, `done` or `failed`;
  - `cost_usd` (numeric), `started_at`, `finished_at`.
- `personalization`: one row per campaign and contact.
  - Primary key `(campaign_id, contact_id)`, both cascading.
  - `status`: `pending`, `ready` or `failed`.
  - `line`, `set_by` (`ai` or `member`), `error` (code), `attempts`, `updated_at`.
  - Index on `(status)` where pending.

## Modules

| File | Content |
|---|---|
| `src/lib/template.ts` | `{{#if}}…{{else}}…{{/if}}`: one stack pass before variables. `AI_FIELDS = ["aiLine"]`. `checkTemplate` reports `unbalanced_condition` and unknown condition fields |
| `src/lib/web-fetch.ts` | `fetchPage(url)` with `node:https`/`node:http`, `lookup` pinned to `resolvePublicHost`, manual redirects (3), 10 s, 1 MB. `htmlToText` (title, meta description, visible text) |
| `src/lib/apify.ts` | `startRun(actor, input, caps)`, `getRun(id)`, `datasetItems(id)`. Bearer token from env, errors as codes |
| `src/lib/enrichment.ts` | `targetsOf(contact)` (website URL, LinkedIn slugs, maps query). Source table (actor, batch input, item → target matching, compaction, per-item price). `runEnrichment(deps)`: queue, start and poll runs, own website fetch, purge |
| `src/lib/ai-line.ts` | `writeOpeningLine` via `respond`, plus `sanitizeLine` (single line, ≤ 300 characters, no URL or email) |
| `src/lib/personalization.ts` | `estimate`, `requestLines` (missing / all / one), `listLines` (paged, filters), `setLine`, `personalizeTick(deps)` (auto-queue for active campaigns, enrichment, generation with up to 3 attempts), `linesFor(campaignId, contactIds)` |
| `src/lib/campaigns.ts` | `aiLine` in `knownVariables`, readiness item `personalization`, preview with the real line, `valuesFor(person, sender, line)` |
| `src/lib/sending.ts` | `claimNext` gate: campaigns that use `aiLine` need a ready line, or a failed one when every use has a fallback. `renderStep` passes the line |
| `src/worker/index.ts`, `src/cli/index.ts` | `personalize-tick` (every minute, expires after 15 min), `enrichment-purge` (daily), CLI `personalize-tick` |
| UI `campaigns/[id]` | `personalization.tsx`: instruction, sources (Apify ones disabled without a token), generate with a confirm dialog and estimate, progress, table with inline edit and regenerate, filters, paging. Sequence editor: `aiLine` in the variable menu, syntax help for conditions |
| `messages/{pl,en}.json` | `campaigns.personalization.*`, readiness and error codes |

## Tick (worker, every minute)

1. For active campaigns that use `aiLine`, add pending rows for enrolled contacts that have none.
2. Pending lines, up to 100: make sure an enrichment row exists for each selected source. Data younger than 30 days is reused; otherwise the row is created as `queued` with its target, or `empty` when there is no target. LinkedIn sources also add `linkedin_posts` once the profile or company is `ok`.
3. Website rows: own fetch, 5 at a time. If it yields fewer than 200 characters, the row is re-queued for Apify when a token is set, otherwise marked `empty`/`failed`.
4. Apify:
   - Poll running runs. Terminal runs store their items per target, missing targets become `empty`, and the cost is recorded.
   - For each source with no running run, start one with up to 25 queued targets. The spend cap is price × items × 1.5, at least $0.50 for Google Maps. Memory and timeout are set (website: 4 GB, 300 s; others: 512 MB, 600 s).
   - A run older than 30 minutes counts as failed.
5. Lines whose sources are all terminal, up to 20 per tick, 4 at a time: the AI writes the line. Without data from any source the line fails with `no_data`: a line made up from the name alone would sound fake, so the fallback is better. AI failures retry up to 3 times.

## Cost estimate

Maximum USD per contact without fresh data:

| Source | Max USD per contact |
|---|---|
| LinkedIn person | 0.004 + 3 posts × 0.002 |
| LinkedIn company | 0.004 + 3 posts × 0.002 |
| Google Maps | 0.0075 |
| Website through Apify | 0.005 (only when the own fetch fails) |
| AI | 0.001 |

## Tests

- **Unit:**
  - template conditions: nesting, else, with spintax and variables, unbalanced, unknown field, linear on 10k characters;
  - `sanitizeLine`;
  - `htmlToText`;
  - `targetsOf`;
  - Apify item matching and compaction;
  - `fetchPage` refuses private addresses and redirects to them, with an injected resolver and a local server.
- **DB:**
  - estimate;
  - request missing / all / one;
  - tick with fake fetch, Apify and AI: reuse within 30 days, website fallback to Apify, run polling, posts stage, retries, failed reason;
  - member edit survives automation;
  - send gate (waiting, fallback, no fallback);
  - readiness;
  - purge;
  - cascade on contact delete.
- **E2E:**
  - a campaign with conditions and `{{aiLine|…}}`;
  - generate (no AI key or no data, so lines fail), edit one line, launch, send-tick;
  - GreenMail shows the edited line for that contact and the fallback for the other;
  - the condition renders per contact;
  - a11y on the campaign page with the section.
