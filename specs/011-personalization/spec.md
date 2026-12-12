# Feature Specification: 011 Personalization

**Feature branch**: `feature/011-personalization`
**Status**: Implemented, PR open

## Goal

Cold emails read as written for one person. Every contact can get an opening line written by AI from what is publicly known about them and their company (website, LinkedIn, Google Maps). Templates can also show or hide whole passages depending on which data a contact has. The team stays in control: lines are generated before sending, cost is shown and confirmed first, and every line can be read and edited.

## User stories

1. **Conditional text (P1)**:
   - A template can contain `{{#if field}}…{{/if}}` and `{{#if field}}…{{else}}…{{/if}}`. A block shows when the field has a non-empty value. Blocks can nest and can hold variables and spintax.
   - The editor lists the syntax. Readiness reports unbalanced blocks and unknown fields like any other template error.
2. **AI opening line (P1)**:
   - A campaign has a personalization section with:
     - an instruction for the AI (what to refer to, tone), which has a sensible default;
     - the sources to use: company website (on by default), LinkedIn profile of the person, LinkedIn page of the company, Google Maps.
   - Templates use `{{aiLine}}`, optionally with a fallback: `{{aiLine|Widzę, że rozwijacie sprzedaż B2B.}}`.
3. **Estimate and confirm (P1)**:
   - "Generate" shows how many contacts will be processed, which sources will be fetched (data younger than 30 days is reused) and the maximum cost in USD. Nothing runs until the member confirms.
   - Members can generate for contacts without a line, or regenerate all.
4. **Review (P1)**:
   - A table shows each audience contact with their line and status (waiting, ready, failed with a reason) and the sources that were found.
   - A member can edit a line, which marks it as set by a member, or regenerate a single line.
   - Filters: all, failed, edited. Progress counts update while lines are generated.
5. **Sending (P1)**:
   - A contact whose line is still waiting is not sent yet.
   - If the line failed, the contact gets the fallback when every use of `{{aiLine}}` in the campaign has one. Otherwise the contact waits until a member writes the line.
   - Preview shows the real line.
6. **Running campaigns (P2)**: contacts that join a running campaign later get their line generated automatically, with the campaign's sources and instruction.

## Requirements

- FR-1101 Conditions are resolved first, then variables, then spintax. Parsing stays linear in template length.
- FR-1102 `aiLine` is a known variable in every campaign. When a template uses it, readiness requires that every audience contact has a line requested. It warns when lines failed and the campaign has no fallback.
- FR-1103 Enrichment data is stored per contact and source and reused for 30 days. Older data is deleted daily, and all of it is deleted with the contact.
- FR-1104 Website: the URL is the contact's website, or the domain of their email address when it is not a free mail domain.
  - MailOcean first fetches the homepage itself.
  - If that yields too little text (for example a JavaScript-only site or bot protection) and Apify is configured, the Apify website crawler fetches it with a browser.
- FR-1105 LinkedIn person and company sources:
  - Inputs are profile and company URLs found in the contact's custom fields (`linkedin.com/in/…`, `linkedin.com/company/…`). When no company URL is known, the company page is looked up by company name.
  - Recent posts (up to 3 from the last month) are fetched for profiles and companies that were found.
  - A person without a profile URL gets no person data; there is no search by name.
- FR-1106 Google Maps: the search is the company name plus the city, taken from a `city`/`miasto` custom field when present. Only the best match is used, with category, rating, review count and up to 3 review texts. Reviewer personal data is never requested.
- FR-1107 Apify runs are batched (up to 25 contacts per run, one running run per source). Each run has a hard spend cap (`maxTotalChargeUsd`), a memory limit and a timeout. The real cost of finished runs is stored and shown.
- FR-1108 Without `APIFY_TOKEN` the Apify sources are disabled in the UI, and the website source uses only MailOcean's own fetch.
- FR-1109 The AI writes one sentence in the campaign's language: at most 300 characters, no links, no email addresses. Its input is the instruction, the product, the contact's name, title and company, and the compacted source data. A line that breaks these rules fails.
- FR-1110 A failed generation is retried up to 3 times. After that the line is "failed" with a reason code: no data, AI not configured, AI failed, or rejected.
- FR-1111 A line edited by a member is never overwritten by automation, only by an explicit "regenerate".

## Security

- SR-1101 Own website fetch:
  - only `http`/`https` on ports 80 and 443;
  - the host is resolved through `resolvePublicHost`, and the connection goes to the vetted IP with TLS servername and certificate check on the hostname;
  - at most 3 redirects, each one vetted again;
  - 10 s timeout, 1 MB body cap, HTML/text content types only;
  - no cookies or credentials are sent.
- SR-1102 Scraped text and posts are untrusted, so the AI prompt treats them as data. The AI output is sanitized (control characters, bidi characters and line breaks removed), length-capped, and rejected if it contains a URL or an email address. Members see every line before launch.
- SR-1103 `APIFY_TOKEN` is a runtime secret, sent only in the `Authorization` header, never logged or shown. Logs carry run ids, sources, counts and HTTP statuses only.
- SR-1104 Data sent to Apify: website URLs, LinkedIn URLs, company names and cities. Email addresses and names are never sent.
- SR-1105 Every action calls `requireMember` and validates with zod (UUIDs, source enum, bounded instruction and line text). Lines pass `toStorable`. Calls that bind personal data are wrapped in `withoutQueryValues`.
- SR-1106 Cost control: generation only after an explicit confirmation showing the maximum cost, plus per-run caps. Shared rate limit on the generate action.

## Clarifications

### Session 2026-12-12 (owner)

- Q: What goes into v1? → A: conditional blocks and the AI opening line. The Polish vocative and salutation were dropped ("olej to"). AI rewriting the whole email is out.
- Q: Where does the AI learn about a contact? → A: contact data plus the company website, and Apify sources: LinkedIn person, LinkedIn company and Google Maps.
- Q: Website fetch? → A: own fetch first, the Apify browser crawler only when that fails.
- Q: When are lines generated? → A: before launch, with a review table, editable and regenerable. A contact without a line waits or gets the fallback.
- Q: Instruction? → A: per campaign, with a default.
- Q: Cost? → A: an estimate and a confirmation before generating; scraped data is kept for 30 days and reused.

### Decided while specifying (recommended options)

- LinkedIn person data only from a profile URL in the contact's custom fields. Search by name is one run per person, slow and unreliable.
- Recent posts are fetched only for profiles and companies that were found.
- New contacts in running campaigns get lines automatically. The member confirmed the campaign's personalization, and the cost per contact is shown.

## Out of scope

Polish vocative and salutation, AI rewriting the whole message, finding LinkedIn profiles by name or email, enrichment as a separate contact feature outside campaigns, per-team Apify accounts, other scrapers.
