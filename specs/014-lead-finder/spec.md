# Feature Specification: 014 Lead finder (Apollo + Google Maps)

**Feature branch**: `feature/014-lead-finder` (stacked on 013)
**Status**: Implemented, PR open

## Goal

The team finds new prospects inside MailOcean instead of buying lists. It searches decision makers by role, company and place in Apollo, and local businesses in Google Maps. Only the chosen ones become contacts on a list, with as much data as the sources give. The data is then ready for personalization (011).

## User stories

1. **Apollo people search (P1)**: `/prospects` has an Apollo tab with these filters:
   - job titles (with "similar titles"), seniority, where the person lives;
   - company headquarters location, company size (employee ranges), revenue range, industries (Apollo names), keywords, technologies used;
   - company domains to include and to exclude, email status.

   The search is free. Results show 100 per page with the page count and total: first name and abbreviated last name, title, company, and whether Apollo has an email. People already in MailOcean are marked.
2. **Add Apollo people (P1)**:
   - The member selects people (at most 100 at a time), picks a list and sees "up to N Apollo credits". Only after confirming are emails revealed, 10 per request.
   - Each person with a work email becomes a contact on the list. The data saved:
     - first name, last name, title, company and website;
     - custom fields: LinkedIn URL, city, country, industry, employee count, Apollo id, email status, source and date.
   - Skipped: people with no email, blocklisted addresses and invalid domains. People who already exist are added to the list. A summary shows what happened.
3. **Google Maps search (P1)**: a Maps tab takes:
   - search phrases (one per line);
   - a location;
   - the number of places per phrase (up to 200);
   - minimum rating, "with website only", "skip closed places", "find emails on the website".

   It shows the maximum cost and runs after a confirmation. The run works in the background through Apify; the page shows its progress and keeps the last searches.
4. **Add Maps businesses (P1)**:
   - The results table shows name, category, rating and reviews, city, website, phone and the emails found.
   - The member selects businesses and a list. Each business with an email becomes a contact: an address on the business's own domain is preferred, otherwise the first one found.
   - The data saved: company, website and phone; custom fields with city, address, category, rating, reviews, Maps URL, LinkedIn, source and date.

## Requirements

- FR-1401 `APOLLO_API_KEY` (key header `x-api-key`) enables the Apollo tab; `APIFY_TOKEN` enables the Maps tab. Without them the tabs explain the setup.
- FR-1402 Apollo search never spends credits. Revealing spends at most one credit per selected person, which is shown before confirming.
- FR-1403 A Maps run has a spend cap: phrases × places × the price of the chosen options × 1.5, at least $0.50. It also has a memory limit and a timeout. At most one Maps run per member runs at a time. Results are capped at 1,000 places.
- FR-1404 New contacts go through the same checks as manual ones: email format, domain check, blocklist, duplicates.
- FR-1405 Provenance (GDPR art. 14): every contact made here gets `source` (Apollo / Google Maps) and `source_date` custom fields. The page reminds that cold commercial email in Poland needs prior consent (art. 398 PKE) and suggests a first step that asks for it.
- FR-1406 Maps searches and their results are deleted after 30 days.

## Security

- SR-1401 Keys are runtime secrets, sent only in headers to fixed hosts, never logged or shown.
- SR-1402 Every action calls `requireMember`, validates its input with zod (bounded arrays and strings, enums, numeric ranges) and is rate limited per member: search 30 per minute, reveal 10 per hour, Maps runs 10 per hour.
- SR-1403 Values from Apollo and Maps are untrusted:
  - text passes `toStorable` and length caps;
  - URLs must be http(s);
  - emails are validated;
  - React renders everything as text.
- SR-1404 Only selected people and businesses are stored. Search results from Apollo are not stored.

## Clarifications

### Session 2026-12-12

- Q: Which sources? → A: Apollo and Google Maps (owner).
- Q: Email verification? → A: Apollo's email status plus the domain check every contact goes through. No paid verifier (decided while owner away).
- Q: Consent (art. 398 PKE)? → A: provenance fields on every contact and a reminder with a consent-first template hint on the page. No automatic first step (decided while owner away).
- Q: Polish registries (CEIDG/KRS)? → A: not in this version.

## Out of scope

Apollo company search (it costs credits per page), phone reveal (needs webhooks), Apollo waterfall enrichment, LinkedIn Sales Navigator, Polish registries, saved searches for Apollo, automatic scheduled prospecting.
