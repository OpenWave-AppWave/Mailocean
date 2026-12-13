# 015 Lead list: live filters, sort, quick views

## Why

After adding leads (Apollo, Google Maps, CSV import), the owner could not quickly narrow and order them: the contact list had only a search box, a list and an address-status filter behind a "Filter" button, a fixed newest-first order and bulk actions limited to the visible page.

## Research (2026-12-13)

- Instantly's lead list filters by data fields, lead status, verification, owner, ESP and engagement conditions, sorts through a menu, and states that it **cannot filter by import date** ([help article](https://help.instantly.ai/en/articles/9823846-advanced-lead-filtering-and-sorting)).
- Patterns for B2B tables ([SaaSUI](https://www.saasui.design/blog/saas-filtering-sorting-ux-patterns), [Stripe filter controls](https://docs.stripe.com/stripe-apps/patterns/filter-controls)):
  - quick views for the few common cuts;
  - a filter bar with the most-used attributes, with the rest behind "more filters";
  - applied filters shown as removable chips with "clear all";
  - column-header sort with a visible direction;
  - a deliberate default sort;
  - filters kept in the URL so a view can be bookmarked and survives back navigation;
  - a designed empty result with a way out.
- Gmail-style "select all N matching" for bulk actions on a filtered set.

## Decisions (decided while owner away; owner asked for this and to decide alone)

1. **Filters apply live**: selects and checkboxes apply at once, typing after 300 ms. There are no "Filter"/"Show" buttons. The same component is used on the contact list, inbox and dashboard. The state lives in the URL.
2. **Quick views** (each replaces the filters and keeps the sort):
   - All, Added today, Last 7 days, From Apollo, From Google Maps, Never contacted, Replied, Leads.
3. **Filters**:
   - Main bar: search (name, email, company, job title), list, address status, lead stage (any lead / a stage / not a lead), source (Apollo / Google Maps / CSV import / added by hand), contact so far (never contacted / contacted / replied / bounced), added (today / 7 / 30 days).
   - "More filters": lead owner (me / member), job title, city, country, industry (contains), has website / phone / LinkedIn.
4. **Sort**: click a column header (contact name, company, location, added date). A second click flips the direction. Empty values always go last. Defaults: newest first by date, A to Z for text. Headers carry `aria-sort`.
5. **Columns**: contact (name, with the address under it), company (job title under it), location, lead stage, lists, status, added (source under it). They fit a 1440 px screen without scrolling.
6. **Bulk actions on all matching**: after selecting a page, "Select all N matching" acts on the whole filter, up to 5,000 contacts. Above that, the member narrows the filter first. The server re-applies the filter from the query; it never trusts ids from the browser for this.
7. **New list in the bulk bar**: "New list…" creates a list and adds the selection in one step.
8. **Export** follows the current filter and sort. The log records only which filter keys were used, never their values.
9. **Shortcuts to the list**:
   - after adding from Apollo or Maps, "Show them in contacts →" opens the list they were added to;
   - the CRM board links to the list filtered to leads (and to "mine").
10. Out of scope: saved views (a bookmarked URL does the job), column visibility, multi-column sort, and filters on CSV custom columns other than `city`, `country` and `industry`.

## Security requirements

- SR-1501: every filter value is parsed against an allow-list or a length cap (`parseContactFilter`). Text values reach SQL only as bound parameters, with `%`/`_` escaped.
- SR-1502: bulk "all matching" re-runs the filter on the server for the signed-in member, capped at 5,000 rows. The action still requires a member and validates the query length.
- SR-1503: exports keep the existing accountability log without personal data.

## Acceptance

- Typing in search narrows the list without a button; the URL holds the filter; back and forward restore it.
- Clicking "Company" sorts A to Z, a second click Z to A, and the header announces the direction.
- Each applied filter shows a chip that removes it; "Clear filters" resets everything but the sort.
- "Select all N matching" plus "Add to list" (also to a new list) works on every matching contact.
- PL/EN strings; axe passes in light and dark themes, in Polish and English.
