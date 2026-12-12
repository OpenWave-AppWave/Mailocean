# Research: 011 personalization

## Template and AI line

- Existing engine (`src/lib/template.ts`): `{{field}}`, `{{field|fallback}}`, spintax, linear-time parsing. Conditions must be resolved before variables (`{{else}}` would otherwise parse as a variable) and before spintax (their braces).
- OpenAI Responses API through `src/lib/openai.ts` (`store: false`, strict JSON schema), model `gpt-6-luna` ($0.10/$0.50 per 1M tokens): about $0.0004 per contact with 3k input tokens.
- Polish vocative: the only fresh library (`@mscode-pl/vocative` 0.2.0, two weeks old) was rejected; the owner dropped vocative from v1.

## Own website fetch

- `fetch` cannot pin the vetted IP; `node:https.request` with a `lookup` that returns the address from `resolvePublicHost` can, and keeps SNI and certificate checks on the hostname. Redirects are followed manually and every hop is vetted again.

## Apify (read 2026-12-12)

### Summary
- **Picks:**
  - LinkedIn person: `harvestapi/linkedin-profile-scraper`. It returns no posts, so recent posts come from a second actor, `harvestapi/linkedin-profile-posts`.
  - LinkedIn company: `harvestapi/linkedin-company`. Its posts come from the same `harvestapi/linkedin-profile-posts`.
  - Google Maps: `compass/crawler-google-places`, which is an Apify-maintained actor.
  - Website: `apify/website-content-crawler`.
- **How the worker calls them:** start the run with `POST https://api.apify.com/v2/actors/{user}~{name}/runs`, poll `GET /v2/actor-runs/{runId}?waitForFinish=60`, then fetch `GET /v2/datasets/{defaultDatasetId}/items?clean=true&format=json`. Send the token as `Authorization: Bearer $APIFY_TOKEN`.
- **Spend cap:** the `maxTotalChargeUsd` query parameter caps each run for every pricing model. Google Maps has `minimalMaxTotalChargeUsd: 0.5`, so set its cap to at least $0.50.
- **Website crawler cost:** this actor charges for platform usage, not per result. Its default run is 8 GB of memory with a 100-hour timeout, so always pass `memory` and `timeout`.
- **Matching results back to contacts:**
  - Profile items carry `query.publicIdentifier`.
  - Maps items carry `searchString`.
  - Website crawler items carry `url` and `crawl.referrerUrl`.
  - Company and posts items don't echo the input. Match company items on `universalName` (the URL slug) and posts on `author.publicIdentifier` / `author.universalName` [INFERENCE].

### 1. Apify REST API

| Item | Fact | Source |
|---|---|---|
| Start a run (async) | `POST https://api.apify.com/v2/actors/:actorId/runs`; the JSON body becomes the actor's INPUT; returns 201 with the Run object in `data` | [actors-runs-post](https://docs.apify.com/api/v2/actors-runs-post.md) |
| Actor ID format | Either the actor ID or `username~actorname` (example: `compass~google-maps-extractor`) | same |
| Legacy prefix | `/v2/acts/` is deprecated but "still fully functional"; new code should use `/v2/actors/` | [API intro](https://docs.apify.com/api/v2.md) |
| `timeout` | Run timeout in seconds; defaults to the actor's configuration | actors-runs-post |
| `memory` | MB, a power of 2, minimum 128 | same |
| `maxItems` | Maximum dataset items you are charged for. Pay-per-result only; it does **not** cap how many items are returned | same |
| `maxTotalChargeUsd` | "maximum total cost of the run… cap the total amount charged for all pricing models" | same |
| `waitForFinish` (on start) | Default 0, maximum 60 seconds | same |
| Other parameters | `restartOnError`, `build`, `webhooks` (Base64-encoded JSON array) | same |
| Poll | `GET https://api.apify.com/v2/actor-runs/:runId?waitForFinish=60` (maximum 60). Works without a token, but then `usageUsd`/`usageTotalUsd` are hidden. Figures right after the run finishes can be preliminary; wait about 10 s for stable ones | [actor-run-get](https://docs.apify.com/api/v2/actor-run-get.md) |
| Statuses | READY (initial); RUNNING, TIMING-OUT, ABORTING (transitional); SUCCEEDED, FAILED, TIMED-OUT, ABORTED (terminal). A terminal run can be resurrected back to RUNNING | [runs-and-builds](https://docs.apify.com/platform/actors/running/runs-and-builds.md) |
| Dataset items | `GET https://api.apify.com/v2/datasets/:datasetId/items?clean=true&format=json`. `clean` means `skipHidden` + `skipEmpty`. Supports `offset`, `limit` and `desc`. "No limit exists to how many items can be returned in one response" | [dataset-items-get](https://docs.apify.com/api/v2/dataset-items-get.md) |
| Sync shortcut | `POST /v2/actors/:actorId/run-sync-get-dataset-items` takes the same parameters. If the run takes more than 300 s, it responds **408**, and if the connection breaks you get no run information. Not suitable for batches | [run-sync-get-dataset-items](https://docs.apify.com/api/v2/actor-run-sync-get-dataset-items-post.md) |
| Auth | Recommended: `Authorization: Bearer <token>`. `?token=` also works but is less secure because URLs end up in logs | API intro |
| Rate limits | Global: 250,000 requests/min per user. Per resource: 60 req/s by default; Run Actor is 400 req/s. Each response carries an `X-RateLimit-Limit` header; exceeding it returns 429 `rate-limit-exceeded` | API intro |
| Errors | `{ "error": { "type", "message" } }` with a 4xx/5xx status, e.g. 401 `token-not-provided`, 404 `record-not-found` | API intro |
| Spend cap for pay-per-event actors | The platform enforces `maxTotalChargeUsd`: once reached, charging and `pushData` stop and the run is aborted. You are "never charged above the limit". The limit applies per run, not per user. Actors can require a minimum cap (`minimalMaxTotalChargeUsd`) | [Store pricing](https://docs.apify.com/actors/store.md), [PPE](https://docs.apify.com/actors/monetize/pay-per-event.md) |
| `apify-actor-start` fee | $0.00005 per GB of run memory, minimum one event (4 GB = $0.0002) | PPE |
| Run object fields used | `data.id`, `data.status`, `data.defaultDatasetId`, `data.usageTotalUsd`, `data.chargedEventCounts`, `data.options.maxTotalChargeUsd` | actors-runs-post response example |

**Call sequence**
```
POST https://api.apify.com/v2/actors/harvestapi~linkedin-profile-scraper/runs?timeout=600&maxTotalChargeUsd=0.50
  Authorization: Bearer $APIFY_TOKEN
  Content-Type: application/json
  {...input...}
→ 201 { data: { id, status: "READY", defaultDatasetId, ... } }

loop: GET https://api.apify.com/v2/actor-runs/{id}?waitForFinish=60
      until status ∈ {SUCCEEDED, FAILED, TIMED-OUT, ABORTED}

GET https://api.apify.com/v2/datasets/{defaultDatasetId}/items?clean=true&format=json
→ JSON array of items (a partial dataset may exist after FAILED/TIMED-OUT/ABORTED [INFERENCE])
```
To stop a run early there is an abort endpoint, `POST /v2/actor-runs/{runId}/abort`. I didn't read its documentation page, so treat it as unverified.

The actor metadata used below (stats, `modifiedAt`, current pricing, default memory and timeout) comes from the public endpoint `GET https://api.apify.com/v2/acts/{user}~{name}`, which needs no token. Input schemas with enums come from `/v2/acts/{user}~{name}/builds/default`.

### 2a. LinkedIn person: `harvestapi/linkedin-profile-scraper`

| Fact | Value |
|---|---|
| Actor | `harvestapi/linkedin-profile-scraper` (ID `LpVuK3Zozwuipa5bp`), community actor by HarvestAPI |
| Pricing | Pay-per-event `profile`: $4.00/1k (FREE/BRONZE), $3.60 (SILVER), $3.20 (GOLD). `profile_with_email` costs $10/1k. No start fee is listed in the current pricing |
| Users | 17,112 in the last 30 days (111,368 total) |
| Success, last 30 days | 8,759,877 of 8,778,965 runs = 99.78%; 14,314 timed out; the Store page shows 100.0% |
| Last build | 2026-12-07 (build 0.0.148) |
| Defaults | 256 MB, timeout 18000 s |
| Cookies/login | None |
| Free plan limit | "limited to scraping up to 200 profiles in total" |
| Batch input | `queries` (URLs or public identifiers), or `urls` / `publicIdentifiers` / `profileIds` |
| `profileScraperMode` enum (exact strings) | `"Profile details no email ($4 per 1k)"`, `"Profile details + email search ($10 per 1k)"` |
| Key output | `linkedinUrl`, `publicIdentifier`, `firstName`, `lastName`, `headline`, `about`, `currentPosition[].companyName`, `experience[]` (`position`, `companyName`, `companyLinkedinUrl`, `description`, `startDate`, `endDate.text`), `location.linkedinText`, `topSkills`, `followerCount` |
| Matching back | Each item has `query: { publicIdentifier, profileId }` plus `status` and `requestId`. Match on the public identifier taken from the contact's URL slug |
| Posts | Not included; use `harvestapi/linkedin-profile-posts` (below) |

Input:
```json
{ "profileScraperMode": "Profile details no email ($4 per 1k)",
  "queries": ["https://www.linkedin.com/in/williamhgates", "https://www.linkedin.com/in/towhid-rahman"] }
```
Output (trimmed):
```json
{ "publicIdentifier": "towhid-rahman", "linkedinUrl": "https://www.linkedin.com/in/towhid-rahman",
  "firstName": "Towhid", "lastName": "Rahman, PharmD",
  "headline": "Pharmacology | Medical Science Liasion | ...", "about": "I find myself at a unique crossroads...",
  "currentPosition": [{ "companyName": "CVS Health" }],
  "experience": [{ "position": "Staff Pharmacist | ...", "companyName": "CVS Health",
    "companyLinkedinUrl": "https://www.linkedin.com/company/cvshealth/", "startDate": {"text":"Jan 2024"}, "endDate": {"text":"Present"} }],
  "query": { "publicIdentifier": "towhid-rahman", "profileId": "ACoAACLevxsBfWQoDUYkHyCP2jzl81cDAvckQEI" },
  "status": 200 }
```

**Recent posts: `harvestapi/linkedin-profile-posts`**

| Fact | Value |
|---|---|
| Users | 15,097 in the last 30 days |
| Success, last 30 days | 99.77% |
| Last build | 2026-12-10 |
| Defaults | 256 MB, timeout 4000 s |
| Pricing | `post` $2.00/1k (FREE), down to $1.50 (GOLD) |
| Other charges | `no-result` (a page with no posts) $0.001; `apify-actor-start` $0.00005; `minimalMaxTotalChargeUsd` 0.002 |
| Input | `targetUrls` takes profile **or company** URLs; `maxPosts` (default 10, 0 = all); `postedLimit` (`24h` \| `week` \| `month`); `includeReposts`; `includeQuotePosts`; `scrapeReactions` / `scrapeComments` (each charged as a post) |
| Output | `content`, `linkedinUrl`, `postedAt.date`, `author.{publicIdentifier, universalName, type, name}`, `engagement.{likes, comments, shares}` |
| Matching back | No input echo; match on `author.publicIdentifier`, or `author.universalName` for companies [INFERENCE] |

```json
{ "targetUrls": ["https://www.linkedin.com/in/satyanadella/", "https://www.linkedin.com/company/google"],
  "maxPosts": 3, "postedLimit": "month", "includeReposts": false }
```

**Finding a profile without a URL:** `harvestapi/linkedin-profile-search-by-name`

| Fact | Value |
|---|---|
| Users | 3,318 monthly |
| Success | 100.0% (Store page) |
| Pricing | "from $3.00 / 1,000 search page results" |
| Input | `firstName`, `lastName`, `strictSearch`, `currentCompanies` (LinkedIn company **URLs**), `locations`, `maxPages`, `maxItems`, `profileScraperMode` (`"Short"`/`"Full"` in the example) |

It takes **one person per run** because `firstName`/`lastName` are scalar strings, so a batch means N runs. I didn't check the per-profile charge in Full mode.

Email to profile: I found no actor that does this. The harvestapi actors only go profile → email.

### 2b. LinkedIn company: `harvestapi/linkedin-company`

| Fact | Value |
|---|---|
| Actor | `harvestapi/linkedin-company` (ID `UwSdACBp7ymaGUJjS`), community actor |
| Pricing | Pay-per-event `apify-default-dataset-item`: $4.00/1k (FREE/BRONZE), $3.00 (SILVER), $2.50 (GOLD) |
| Start fee | `apify-actor-start` $0.00005 |
| Minimum spend cap | `minimalMaxTotalChargeUsd` 0.004 |
| Users | 8,123 in the last 30 days (39,419 total) |
| Success, last 30 days | 2,171,357 of 2,174,096 runs = 99.87% |
| Last build | 2026-12-05 (0.0.49) |
| Defaults | 256 MB, timeout 30000 s |
| Cookies/login | None |
| Input | `companies` (array of company URLs) and/or `searches` (array of company names; "We will find company URL by name via LinkedIn search") |
| Output | `linkedinUrl`, `universalName`, `name`, `tagline`, `website`, `description`, `industries[]`, `specialities[]`, `employeeCount`, `employeeCountRange.start`, `followerCount`, `foundedOn.year`, `companyType`, `locations[]` (`headquarter`, `parsed.city`) |
| Matching back | The documented output has no input echo. Match on `universalName`, the slug from `/company/<slug>`. Name searches can't be matched reliably; compare `name`/`website` [INFERENCE] |
| Posts | Not included; pass the company URL to `harvestapi/linkedin-profile-posts` |
| Lookup by domain | Not documented |

```json
{ "companies": ["https://www.linkedin.com/company/google", "https://www.linkedin.com/company/microsoft"],
  "searches": ["Acme Sp. z o.o."] }
```
```json
{ "universalName": "netflix", "linkedinUrl": "https://www.linkedin.com/company/netflix", "name": "Netflix",
  "tagline": "Play, pause, and resume...", "website": "https://jobs.netflix.com?...",
  "description": "Netflix is one of the world's leading entertainment services...",
  "industries": ["Entertainment Providers"], "employeeCount": 16985, "employeeCountRange": {"start": 10001},
  "followerCount": 10899841, "foundedOn": {"year": 1997}, "companyType": "Public Company" }
```

### 2c. Google Maps: `compass/crawler-google-places`

| Fact | Value |
|---|---|
| Actor | `compass/crawler-google-places` (ID `nwua9Gu5YrADL7ZDj`), developed by Compass and labelled "(Apify)" on the Store page |
| Place price | `place-scraped` $4.00/1k (FREE), $3.00 (BRONZE), $2.00 (SILVER), $1.50 (GOLD) |
| Start fee | `apify-actor-start` $0.00005 per GB; default memory is 4096 MB, so about $0.0002 |
| Add-ons | `place-details-scraped` $0.002/place (charged whenever `maxReviews` > 0); `review-scraped` $0.0005; `filter-applied` $0.001 per place per filter; `contact-details-scraped` $0.002; `lead-scraped` $0.005 (all FREE tier) |
| Minimum spend cap | **`minimalMaxTotalChargeUsd: 0.5`** |
| Users | 50,510 in the last 30 days (739,344 total) |
| Success, last 30 days | 3,550,194 of 3,672,246 runs = 96.68%, with 69,395 failed; the Store page shows 98.1% |
| Last build | 2026-12-11 (0.14.811) |
| Defaults | 4096 MB, timeout 604800 s |
| Input | `searchStringsArray`, `locationQuery` (one per run), `maxCrawledPlacesPerSearch`, `language`, `maxReviews`, `reviewsSort` (`newest` \| `mostRelevant` \| …; default `newest`), `skipClosedPlaces`, `scrapePlaceDetailPage`, `scrapeContacts`, `placeIds`, `startUrls` |
| Search terms | Can also take `place_id:ChIJ…` entries |
| Batching | `locationQuery` is a single value, so a batch of companies in different cities puts the city inside each search term ("Firma X Kraków"). The README says that caps a term at 120 results, which doesn't matter with `maxCrawledPlacesPerSearch: 1` [INFERENCE] |
| Output | `title`, `categoryName`, `categories[]`, `totalScore`, `reviewsCount`, `reviewsDistribution`, `website`, `phone`, `address`, `city`, `placeId`, `url`, `permanentlyClosed`, `reviews[]` (`text`, `stars`, `publishedAtDate`, `name`, `responseFromOwnerText`) |
| Matching back | `searchString` is on every item. The README example shows it as `"Direct Detail URL: …"` for URL input; for search terms it should contain the term [INFERENCE]. `rank` is also present |
| Personal data | Reviewer details are excluded unless `scrapeReviewsPersonalData` is set (`reviewId` is always included). The default value isn't in the parts I read, so set it to `false` explicitly |

```json
{ "searchStringsArray": ["Acme Sp. z o.o. Kraków", "Foo Bar Warszawa"],
  "maxCrawledPlacesPerSearch": 1, "language": "pl",
  "maxReviews": 3, "reviewsSort": "mostRelevant", "scrapeReviewsPersonalData": false }
```
```json
{ "searchString": "...", "title": "Kim's Island", "categoryName": "Chinese restaurant",
  "categories": ["Chinese restaurant","Delivery Restaurant"], "totalScore": 4.5, "reviewsCount": 91,
  "website": "http://kimsislandsi.com/", "address": "175 Main St, Staten Island, NY 10307",
  "placeId": "ChIJJQz5EZzKw4kRCZ95UajbyGw",
  "reviews": [{ "text": "Excellent  food great service n always  on time", "stars": 5,
                "publishedAtDate": "2024-10-11T01:23:42.544Z" }] }
```
Worked example [INFERENCE]: 1 place with 3 reviews on the FREE tier costs $0.004 + $0.002 + 3 × $0.0005 = $0.0075, plus the start fee. Because of the $0.50 minimum cap, batch places into one run.

### 2d. Website: `apify/website-content-crawler`

| Fact | Value |
|---|---|
| Actor | `apify/website-content-crawler` (ID `aYG0l9s7dbB7j3gbS`), official Apify actor |
| Pricing | Pay per **platform usage** (compute units at $0.25/CU baseline). The README estimates $0.5–5 per 1k pages with a headless browser and $0.2 per 1k with raw HTTP |
| Users | 11,858 in the last 30 days (188,011 total) |
| Success, last 30 days | 3,574,291 of 3,718,207 runs = 96.13%, with **125,416 timed out**; the Store page shows 99.9% |
| Last build | 2026-12-11 (`version-0`, 0.3.113) |
| Defaults | **8192 MB**, timeout **360000 s**, `restartOnError: true`, build `version-0` |
| `crawlerType` enum | `playwright:adaptive`, `playwright:firefox`, `cheerio`, `jsdom` (deprecated), `playwright:chrome` (deprecated). The schema default is `playwright:firefox`; the prefill is `adaptive` |
| `startUrls` | Format `[{ "url": "…" }]`. Start URLs are always crawled |
| `maxCrawlDepth` | 0 means start URLs only; links found on them are depth 1 |
| `maxCrawlPages` | Counts start URLs and empty pages. It is **per run, not per site** |
| `maxResults` | Caps stored pages and files |
| Other inputs | `includeUrlGlobs` / `excludeUrlGlobs` apply only to links found on pages; `useSitemaps`; `removeCookieWarnings`; `saveMarkdown`; `htmlTransformer` (default `readableText`); `respectRobotsTxtFile` (default true) |
| Output | `url`, `crawl.{loadedUrl, referrerUrl, depth}`, `metadata.{title, description, languageCode, canonicalUrl}`, `text`, `markdown` |
| Matching back | Match on `url`, or the hostname of `crawl.referrerUrl` |

Minimal input to crawl the homepage plus 1–2 about pages per site in one batch. The glob behaviour is [INFERENCE]: the docs say include globs "extend" crawling beyond start URLs, so links under the start URL may still be crawled. `maxCrawlPages` is a global safety cap, not a per-site limit.
```json
{ "startUrls": [{ "url": "https://acme.pl/" }, { "url": "https://foo.com/" }],
  "crawlerType": "playwright:firefox",
  "maxCrawlDepth": 1,
  "includeUrlGlobs": [{ "glob": "https://*/{about,about-us,o-nas,o-firmie,company}{,/**}" }],
  "maxCrawlPages": 6, "maxResults": 6,
  "useSitemaps": false, "removeCookieWarnings": true, "saveMarkdown": false, "proxyConfiguration": { "useApifyProxy": true } }
```
- I didn't read the exact object shape of `includeUrlGlobs` items (`{ "glob": … }`); check it in the input schema.
- If you can't control the scope, a simpler option is to send explicit start URLs (homepage, `/o-nas`, `/about`) with `maxCrawlDepth: 0`. Pages that don't exist (404) still count toward the limits.
- Pass `?memory=4096&timeout=300` (or less) on the run call.

Output (trimmed):
```json
{ "url": "https://docs.apify.com/academy/web-scraping-for-beginners",
  "crawl": { "loadedUrl": "...", "referrerUrl": "https://docs.apify.com/academy", "depth": 0 },
  "metadata": { "title": "Web scraping basics for JavaScript devs | ...", "description": "...", "languageCode": "en" },
  "text": "Skip to main content\nOn this page\nWeb scraping for beginners\n..." }
```

### Risk notes
- **harvestapi actors (profile, posts, company, search):**
  - These are third-party community actors and the source is closed (`isSourceCodeHidden: true` on the profile scraper).
  - Contact names and LinkedIn URLs go to Apify and to HarvestAPI.
  - The README disclaims any affiliation with LinkedIn. LinkedIn's User Agreement forbids scraping [general knowledge, not read in this session].
  - Data protection (GDPR) needs a legal basis for processing contact data. Pricing can change, with notice per `pricingInfos`.
  - The free plan is capped at 200 profiles.
- **compass/crawler-google-places:**
  - Google Maps terms restrict scraping [general knowledge, not read].
  - Review texts are content written by third parties, and the actor flags reviewer fields as personal data. Keep `scrapeReviewsPersonalData` false.
  - Company names and cities go to Apify.
  - The 30-day success rate is about 96.7%, and the $0.50 minimum spend cap applies.
- **apify/website-content-crawler:**
  - Only public company sites are crawled; it respects `robots.txt` by default.
  - Contact domains go to Apify.
  - Cost is the least predictable of the four (compute-based). Defaults of 8 GB memory and a 100-hour timeout, plus 125k timeouts in 30 days, mean you must always set `memory`, `timeout` and page caps.
- **All of them:**
  - Apify becomes a processor of contact data, which needs a data processing agreement and an entry in the privacy policy [INFERENCE].
  - `APIFY_TOKEN` should go only in the Authorization header, never in URLs, because URLs get logged.
  - The run-get endpoint works without a token, so treat run IDs as secrets.

### Sources read
- API: [actors-runs-post](https://docs.apify.com/api/v2/actors-runs-post.md), [actor-run-get](https://docs.apify.com/api/v2/actor-run-get.md), [run-sync-get-dataset-items](https://docs.apify.com/api/v2/actor-run-sync-get-dataset-items-post.md), [dataset-items-get](https://docs.apify.com/api/v2/dataset-items-get.md), [API intro, auth, rate limits](https://docs.apify.com/api/v2.md), [runs-and-builds](https://docs.apify.com/platform/actors/running/runs-and-builds.md), [Store pricing](https://docs.apify.com/actors/store.md), [pay-per-event](https://docs.apify.com/actors/monetize/pay-per-event.md)
- Actor pages: [profile scraper](https://apify.com/harvestapi/linkedin-profile-scraper.md), [profile posts](https://apify.com/harvestapi/linkedin-profile-posts.md), [search by name](https://apify.com/harvestapi/linkedin-profile-search-by-name.md), [company](https://apify.com/harvestapi/linkedin-company.md), [Google Maps](https://apify.com/compass/crawler-google-places.md), [website content crawler](https://apify.com/apify/website-content-crawler.md), [dev_fusion profile scraper](https://apify.com/dev_fusion/linkedin-profile-scraper.md) (compared and rejected: 671 monthly users, 2.48 stars)
- Actor metadata (`https://api.apify.com/v2/acts/{id}`): harvestapi~linkedin-profile-scraper, harvestapi~linkedin-company, harvestapi~linkedin-profile-posts, compass~crawler-google-places, apify~website-content-crawler
- Input schemas: `…/builds/default` for the profile scraper, website content crawler and Google Maps

Not checked: whether the harvestapi actors write error items to the dataset when a URL doesn't resolve, the exact `includeUrlGlobs` item format, the abort endpoint's page, and the per-profile price of search-by-name in Full mode. The biggest risk is that the LinkedIn data comes from closed-source third-party actors working against LinkedIn's terms, and every enrichment sends contact data outside the app.