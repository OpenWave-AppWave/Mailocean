# Research: 014 lead finder (read 2026-12-12)

Owner's choice of sources: Apollo + Google Maps (Apify). Polish registries (CEIDG/KRS/REGON) and LinkedIn Sales Navigator scrapers were offered and not chosen.

## 1. Apollo authentication and base URL
- **Base URL:** `https://api.apollo.io/api/v1`
- **Header:** `x-api-key: <key>`. Error suggestions spell it `X-Api-Key`; HTTP headers are case-insensitive.
- **Which key works:** each endpoint below accepts either a scoped key that has that endpoint enabled (`api/v1/mixed_people/api_search`, `api/v1/mixed_companies/search`, `api/v1/people/match`, `api/v1/people/bulk_match`) or a **Master API key**.
  - A key without the scope gets `403` with `AUTH.AUTHORIZATION.ENDPOINT_ACCESS_DENIED`. The legacy `error_code` is `API_INACCESSIBLE`.
  - A bad key gets `401` with `AUTH.AUTHENTICATION.API_KEY_INVALID`.
- **Free accounts:** they can call all four endpoints, but the Apollo account must be registered with a work email address. "Additional account eligibility requirements may apply."
- **Error format:** read `error_details.code`. The old root fields (`error`, `error_code`, `message`) are removed after 2027-02-16.

Sources: https://docs.apollo.io/reference/people-api-search, https://docs.apollo.io/reference/organization-search, https://docs.apollo.io/reference/people-enrichment, https://docs.apollo.io/reference/bulk-people-enrichment

## 2. People search: `POST /mixed_people/api_search`
**Cost:** 0 credits. It never returns emails or phone numbers.

**Display limit:** 50,000 records, which is 100 per page and at most 500 pages.

The docs list the parameters as query parameters. Sending them in a JSON body probably works too [INFERENCE]. The array parameters use the `name[]=` form.

### Filters

| Parameter | Values / notes |
|---|---|
| `person_titles[]` | Matches any one title; fuzzy matching, so `marketing manager` also finds `content marketing manager` |
| `include_similar_titles` | boolean; `false` keeps only strict title matches |
| `person_not_titles[]`, `person_not_past_titles[]` | Exclusions. Titles + not-titles together must be fewer than 100 unique entries, otherwise `422` |
| `person_seniorities[]` | `owner`, `founder`, `c_suite`, `partner`, `vp`, `head`, `director`, `manager`, `senior`, `entry`, `intern` (current title only) |
| `person_locations[]`, `person_not_locations[]` | Where the person lives: city, US state, country or postal code (US, DE, UK only). A German code needs the country, e.g. `"10115, germany"` |
| `organization_locations[]`, `organization_not_locations[]` | Employer **headquarters** location, same formats |
| `q_keywords` | Free-text string |
| `q_person_name` | Name only; results contain all the words |
| `q_organization_domains_list[]` | Up to 1,000 domains, without `www.` or `@`. Matches the current **or a previous** employer |
| `not_organization_websites_list[]` | Excludes employers by domain; also accepts a URL or an email address |
| `organization_ids[]` | Apollo organization ids, taken from company search |
| `lookalike_organization_ids[]` | At most 5 seed companies; people at the seeds themselves are excluded |
| `organization_num_employees_ranges[]` | Strings like `"1,10"`, `"250,500"`, `"10000,20000"` |
| `revenue_range[min]`, `revenue_range[max]` | Integers, no symbols or commas |
| `currently_using_any_of_technology_uids[]`, `currently_using_all_of_technology_uids[]`, `currently_not_using_any_of_technology_uids[]` | Technology uids such as `salesforce`, `google_analytics`, `wordpress_org`. The full list is a CSV at https://api.apollo.io/v1/auth/supported_technologies_csv |
| `contact_email_status[]` | `verified`, `unverified`, `likely to engage`, `unavailable` |
| `organization_industry_tag_ids[]`, `organization_not_industry_tag_ids[]` | Industry ids (see section 5) |
| `organization_industries[]` | Exact lowercase Apollo industry names, e.g. `information technology & services`; no partial matches |
| `organization_naics_codes[]`, `not_organization_naics_codes[]` | Prefix match; ranges like `31-33` work |
| `organization_sic_codes[]`, `not_organization_sic_codes[]` | Prefix match; no ranges |
| `q_organization_job_titles[]`, `organization_job_locations[]` | Job postings at the employer |
| `organization_num_jobs_range[min]`, `organization_num_jobs_range[max]` | Number of active job postings |
| `organization_job_posted_at_range[min]`, `organization_job_posted_at_range[max]` | Dates in `YYYY-MM-DD` |
| `organization_headcount_growth_past_n_months` | `6`, `12` or `24` |
| `organization_headcount_growth_range[min]`, `organization_headcount_growth_range[max]` | Whole-number percentages; the filter only applies when sent together with the months parameter |
| `page`, `per_page` | `per_page` at most 100 |

### Response
```json
{ "total_entries": 232764882,
  "people": [{ "id": "67bdafd0c3a4c50001bbd7c2", "first_name": "Andrew",
    "last_name_obfuscated": "Hu***n", "title": "Professor …",
    "last_refreshed_at": "2025-11-04T23:20:32.690+00:00",
    "has_email": true, "has_city": true, "has_state": true, "has_country": true,
    "has_direct_phone": "Yes",
    "organization": { "name": "Scicomm Media", "has_industry": true, "has_phone": false,
      "has_city": true, "has_state": true, "has_country": true, "has_zip_code": false,
      "has_revenue": false, "has_employee_count": true } }] }
```
- There is **no `pagination` object** in this response, only `total_entries`.
- `title` can be null.
- `has_direct_phone` is either `"Yes"` or `"Maybe: please request direct dial via people/bulk_match"`.
- A `429` example message reads "600 times per hour" for this endpoint (an older plan text).

## 3. Company search: `POST /mixed_companies/search`
**Cost:** 1 credit per page (up to 100 results). Same 50,000-record / 500-page display limit.

**Filters:**
- `q_organization_domains_list[]`, `organization_num_employees_ranges[]`
- `organization_locations[]`, `organization_not_locations[]`
- `organization_industry_tag_ids[]`, `organization_not_industry_tag_ids[]`, `organization_industries[]`
- NAICS and SIC codes and their `not_` versions
- `revenue_range[min|max]`, `currently_using_any_of_technology_uids[]`
- `q_organization_keyword_tags[]`, `q_not_organization_keyword_tags[]`, `q_organization_name`, `organization_ids[]`
- `latest_funding_amount_range[min|max]`, `total_funding_range[min|max]`, `latest_funding_date_range[min|max]`
- The same job-posting, headcount-growth, lookalike and `not_organization_websites_list[]` filters as people search
- `page`, `per_page`

**Response:** `pagination {page, per_page, total_entries, total_pages}` plus `organizations[]`. Each organization has `id`, `name`, `website_url`, `linkedin_url`, `primary_domain`, `phone`, `founded_year` and `logo_url`. It also returns `accounts[]` and `breadcrumbs`. Source: https://docs.apollo.io/reference/organization-search

## 4. Revealing emails: `POST /people/match` (one person) and `POST /people/bulk_match` (≤ 10)

### Request
```json
POST /people/bulk_match
{ "details": [ { "id": "64a7ff0cc4dfae00013df1a5" } ] }
```
- Each `details[]` entry (or the top-level parameters for `/people/match`) can carry `id`, `first_name`, `last_name`, `name`, `email`, `hashed_email`, `organization_name`, `domain` and `linkedin_url`.
- **Flags** (query parameters):
  - `reveal_personal_emails`, default false. Personal emails are never revealed for people in GDPR regions.
  - `reveal_phone_number`, default false. Needs an HTTPS `webhook_url`, or `poll_only=true` and then polling `GET /webhook_result/{request_id_str}`. Sending both `webhook_url` and `poll_only=true` returns `400 WEBHOOK_URL_WITH_POLL_ONLY`.
  - `run_waterfall_email` and `run_waterfall_phone` run asynchronously and also need a webhook or `poll_only`.
- **Work email:** the work `email` comes back by default; it does not need `reveal_personal_emails` (the doc example returns it without the flag).

### Response
```json
{ "status": "success", "total_requested_enrichments": 1, "unique_enriched_records": 1,
  "missing_records": 0, "credits_consumed": 1,
  "matches": [{ "id": "64a7…", "first_name": "Marcus", "last_name": "Ellery", "name": "Marcus Ellery",
    "linkedin_url": "http://www.linkedin.com/in/…", "title": "VP of Sales Operations",
    "email": "marcus.ellery@apollo.io", "email_status": "verified",
    "extrapolated_email_confidence": null, "match_confidence": "high",
    "city": "San Francisco", "state": "California", "country": "United States", "seniority": "founder",
    "organization": { "id": "5e66…", "name": "Apollo.io", "website_url": "http://www.apollo.io",
      "primary_domain": "apollo.io", "industry": "information technology & services",
      "estimated_num_employees": 1600, "industry_tag_id": "5567cd4773696439b10b0000",
      "industry_tag_hash": { "information technology & services": "5567cd4773696439b10b0000" },
      "city": "San Francisco", "country": "United States" } }],
  "request_id_str": "1039995589705121975" }
```
- `/people/match` returns a single `person` object instead of `matches` [INFERENCE: from the "Enrich People Data" guide's example].
- `match_confidence` is one of `high`, `medium`, `low`, `none`.
- In bulk requests without waterfall, an **unmatched person is `null`** in `matches`.
- `credits_consumed` can be a fraction, so parse it as a decimal.
- **`email_status` values:** the schema has no enum. The help center lists Verified, Unverified, Update required, Unavailable, User-managed and Catch-all. The exact API strings beyond `verified` (likely `unverified`, `unavailable`, …) are [INFERENCE].
- **When there is no email:** `email` is null and the status is "unavailable" [INFERENCE]. You are not charged an email credit, but a matched person still costs the 1 demographic credit.

### Credits
- 1 credit per person for "demographics or email", plus 8 more if a mobile phone is returned.
- 0 credits if nothing chargeable is found or `match_confidence` is `none`. A `low` match is charged only if Apollo returns data you didn't send.
- A verified email that bounces within 30 days is refunded automatically (help center).
- Waterfall email typically costs 1–4 credits and can exceed 20.

Sources: https://docs.apollo.io/reference/bulk-people-enrichment, https://docs.apollo.io/reference/people-enrichment, https://docs.apollo.io/docs/api-pricing, https://knowledge.apollo.io/hc/en-us/articles/4423314404621

## 5. Filtering by industry
- Use `organization_industries[]` with exact lowercase names, or `organization_industry_tag_ids[]` with ids.
- Apollo has no industry-list endpoint. You get ids from organization enrichment (or from the `organization` object in a people/match response): `industry_tag_id` and the `industry_tag_hash` map from name to id. That costs 1 credit per company.
- So for a picker, the names in `organization_industries[]` are the practical choice. You would need a static list of Apollo's industry names [INFERENCE: the docs don't publish one].
- NAICS and SIC prefix codes are an alternative that needs no lookup.

## 6. Rate limits
Limits are **per team and per endpoint**, in fixed windows that start at your first request rather than on the clock. Source: https://docs.apollo.io/reference/rate-limits

| Limit | Free | Basic | Professional | Organization |
|---|---|---|---|---|
| Search (people/company), per minute | 50 | 200 | 200 | 200 |
| Search, per hour | 200 | 6,000 | 6,000 | 6,000 |
| Search, per day | 600 | 50,000 | 50,000 | 50,000 |
| Enrichment, per minute | 50 (bulk: 20) | 1,000 | 1,000 | 1,000 |
| Enrichment, per hour | 200 (bulk: 100) | none | none | none |
| Enrichment, per day | 600 | none | none | none |

- **Response headers:** `x-rate-limit-minute`, `x-rate-limit-hourly`, `x-rate-limit-24-hour`, `x-minute-usage`, `x-hourly-usage`, `x-24-hour-usage`, `x-minute-requests-left`, `x-hourly-requests-left`, `x-24-hour-requests-left`.
- **On `429`:**
  - `USAGE.RATE_LIMIT.API_RATE_LIMIT_EXCEEDED`: wait for the `retry-after` header (seconds). `error_details.context.window.value` tells you which window: `minute`, `hour` or `day`.
  - `USAGE.RATE_LIMIT.PLATFORM_RATE_LIMIT` (Apollo-wide load): no header; wait `suggestions[].retry_after_seconds`, 60 s.
- Legacy plans can have different limits; `GET` on the "view API usage stats" endpoint gives your actual ones.

## 7. Apify `compass/crawler-google-places`
Sources: https://apify.com/compass/crawler-google-places/input-schema, `https://api.apify.com/v2/acts/compass~crawler-google-places` (pricing) and `…/builds/default` (input and output schema).

### Input fields
| Field | Type / values |
|---|---|
| `searchStringsArray` | string[]. Putting the location inside the term caps results at 120. Also accepts `place_id:ChIJ…` |
| `locationQuery` | Free text such as `"Warsaw, Poland"`; a whole country is split into subregions automatically. Alternatives: `countryCode`, `city`, `state`, `county`, `postalCode`, `customGeolocation` (GeoJSON, longitude first). Don't combine these with `locationQuery` |
| `maxCrawledPlacesPerSearch` | integer per search term; leave empty for all places |
| `language` | enum such as `en`, `de`, `cs`, … (Polish `pl` is presumably in the list [INFERENCE: not shown in the part I read]) |
| `categoryFilterWords` | string[] of Google categories (4,000+). Charged once per place no matter how many categories |
| `searchMatching` | `all` (default), `only_includes`, `only_exact` |
| `placeMinimumStars` | `""`, `two`, `twoAndHalf`, `three`, `threeAndHalf`, `four`, `fourAndHalf`. Places without reviews are skipped |
| `website` | `allPlaces` (default), `withWebsite`, `withoutWebsite` |
| `skipClosedPlaces` | boolean, default false |
| `scrapeContacts` | boolean. Scrapes the business website; excludes big chains. Also adds an `impressum` object for DE/AT/CH sites |
| `maximumLeadsEnrichmentRecords` | integer, default 0. Named employees per place with a website |
| `leadsEnrichmentDepartments` | e.g. `["sales","marketing"]` |
| `verifyLeadsEnrichmentEmails` | boolean |
| `scrapePlaceDetailPage` | boolean, default false |

### Output per place
- **Base fields:** `title`, `categoryName`, `categories`, `address`, `street`, `city`, `postalCode`, `countryCode`, `website`, `phone`, `phoneUnformatted`, `totalScore`, `reviewsCount`, `placeId`, `permanentlyClosed`, `temporarilyClosed`, `location {lat,lng}`.
- **With `scrapeContacts`:** `emails: string[]`, `phones: string[]`, `phonesUncertain: string[]`, `linkedIns: string[]`, plus `facebooks`, `instagrams`, `twitters`, `youtubes`, `tiktoks`, `pinterests` and `impressum`.
- **With leads enrichment:** `leadsEnrichment[]` entries with `firstName`, `lastName`, `jobTitle` and `email`, plus phone and LinkedIn according to the description.

### Prices
These are pay-per-event prices from the pricing entry in effect since 2026-06-30, in USD per event, by Apify plan (FREE / BRONZE / SILVER / GOLD):

| Event | FREE | BRONZE | SILVER | GOLD |
|---|---|---|---|---|
| `place-scraped` | 0.004 | 0.003 | 0.002 | 0.0015 |
| `filter-applied` (per place, per filter) | 0.001 | 0.001 | 0.00075 | 0.000525 |
| `contact-details-scraped` (`scrapeContacts`, per place) | 0.002 | 0.002 | 0.0015 | 0.00105 |
| `lead-scraped` (per lead) | **0.10** | 0.005 | 0.005 | 0.004 |
| `lead-email-verified` | **0.10** | 0.004 | 0.003 | 0.002 |
| `place-details-scraped` | 0.002 | 0.002 | 0.0015 | 0.00105 |

- Each place is charged `filter-applied` once per active filter. That covers `website`, `placeMinimumStars`, `skipClosedPlaces`, `searchMatching` and `categoryFilterWords`.
- Leads and email verification cost **$0.10 each on the FREE plan** but $0.002–0.005 on paid plans.
- There is also a run-start fee of $0.00005 per GB of memory.
- `minimalMaxTotalChargeUsd` is 0.5.

Two things I couldn't confirm: Apollo publishes no enum for `email_status` (I used the help-center names) and no list of industry names, and I didn't check whether these search endpoints accept JSON bodies in place of query parameters. Apollo's error format changes on 2027-02-16, so parse `error_details`, not the legacy fields.