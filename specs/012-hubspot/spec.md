# Feature Specification: 012 HubSpot two-way sync

**Feature branch**: `feature/012-hubspot` (stacked on 011)
**Status**: Implemented, PR open

## Goal

Deals worked in MailOcean show up in HubSpot, the team's system of record, and work done in HubSpot comes back. A lead can move forward in either tool without anyone copying data by hand.

## User stories

1. **Connect (P1)**: an **Integrations** page shows whether `HUBSPOT_TOKEN` is configured and working (the account's pipelines can be read).
   - A member picks the HubSpot deal pipeline and maps each MailOcean stage (New, In progress, Meeting, Proposal, Won, Lost) to a stage of that pipeline. The mapping is suggested automatically: by order, with won and lost going to the closed stages.
   - Sync is switched on and off there. The page also has a "Sync now" button and shows the last sync, the last error, and how many contacts and deals are linked.
2. **MailOcean → HubSpot (P1)**: every contact in the CRM pipeline is upserted in HubSpot by email:
   - **Contact fields:** first and last name, company, job title, website, phone.
   - **Deal:** each lead gets one deal, linked to the HubSpot contact, with:
     - stage, mapped from the lead's stage;
     - amount, from the lead's value in PLN;
     - owner, matched by the member's email to a HubSpot owner.
   - **Notes:** the lead's CRM notes, the replies they sent and the answers written in MailOcean are added once as notes on the HubSpot contact.
3. **HubSpot → MailOcean (P1)**:
   - **Linked deals:** stage, amount and owner changes in the chosen pipeline come back to the lead. A HubSpot stage that is not in the mapping leaves the lead as it is.
   - **New deals:** a deal created in HubSpot in that pipeline creates or updates the MailOcean contact of its first associated contact and puts it in the pipeline.
   - **Linked contacts:** changes to their contact fields come back.
4. **Schedule (P1)**: the worker syncs every 5 minutes (`hubspot-sync`), and the CLI can run the same sync (`hubspot-sync`).

## Requirements

- FR-1201 Only CRM leads (contacts with a stage) are pushed. Cold prospects never go to HubSpot: they would clutter the CRM and count as HubSpot contacts.
- FR-1202 Each sync run pulls first, then pushes.
  - A side counts as changed when its current values differ from the values stored at the last sync (a hash per link).
  - If both sides changed, the more recent modification wins: HubSpot's last-modified time against MailOcean's `updated_at`.
- FR-1203 The pull re-reads with a 5-minute overlap, because HubSpot search indexes changes with a delay. Applying the same change twice changes nothing.
- FR-1204 Batches: up to 100 contacts per upsert and 200 results per search page.
  - Search calls are spaced to stay under 5 per second.
  - A 429 or 5xx response is retried up to 3 times with backoff. A run stops at the first persistent error and records it.
- FR-1205 Deleting a lead or a contact in MailOcean never deletes anything in HubSpot. An erased contact leaves a tombstone link (HubSpot ids only) so it is never imported again; a lead taken out of the pipeline keeps its link but is ignored. Deleting a deal in HubSpot leaves the MailOcean lead as it is.
- FR-1206 Stage changes coming from HubSpot are recorded in the lead history as automatic moves.

## Security

- SR-1201 `HUBSPOT_TOKEN` is a runtime secret, sent only in the Authorization header to the fixed host `api.hubapi.com`. It is never logged, shown or sent to the browser; the page only shows whether it is configured.
- SR-1202 Every action calls `requireMember` and validates its input with zod: pipeline and stage ids are checked against the pipelines read from HubSpot. "Sync now" is rate limited.
- SR-1203 Values from HubSpot are untrusted input:
  - text passes `toStorable` and length caps;
  - emails are validated;
  - amounts must be integers in the allowed range;
  - owners must be active members.
- SR-1204 Personal data goes to HubSpot, a processor the team already uses, and only for leads. Logs carry ids, counts and HTTP statuses only.

## Clarifications

### Session 2026-12-12 (decided while owner away, recommended options)

- Q: Token? → A: a HubSpot Service Key (or an existing private app token) in `HUBSPOT_TOKEN`. New private apps can no longer be created.
- Q: What syncs? → A:
  - contacts and deals both ways, for leads only;
  - notes, replies and answers one way, to HubSpot;
  - tasks and companies are not synced.
- Q: Change detection? → A: polling search every 5 minutes. Webhooks would need a public HubSpot app.
- Q: Conflicts? → A: the newer change wins.
- Q: Deletions? → A: never propagated.

## Out of scope

Companies, tasks, HubSpot lists or marketing subscriptions, custom properties, several pipelines, webhooks, initial import of all HubSpot contacts.
