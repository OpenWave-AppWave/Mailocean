# Plan: 012 HubSpot two-way sync

- **Schema (migration 0016):**
  - `integration`: one row, `hubspot`. Holds `enabled`, `config` (pipeline and stage map), cursors, `configured_by_id`, the last sync time and the last error.
  - `hubspot_link`: a contact, deal or note linked to its HubSpot id, plus a local and a remote hash. It cascades with the contact.
- **`src/lib/hubspot.ts`:** a fetch client covering pipelines, owners, contacts (batch upsert, update, read), deals (create with association 3, update, associated contacts, search) and notes (association 202).
  - Retries 423, 429 and 5xx three times with backoff.
  - Spaces search calls 250 ms apart.
  - Validates every response with zod.
- **`src/lib/hubspot-sync.ts`:** `runHubspotSync`, run by the worker every 5 minutes, by the CLI, and by "Sync now". Steps:
  1. Load owners and members, and map them by email.
  2. Pull deals of the pipeline that changed since the cursor minus 5 minutes.
     - A linked deal is applied when its remote hash changed. When both sides changed, the newer wins.
     - An unlinked deal imports its first contact.
  3. Pull linked lead contacts (batch read): first and last name, company, job title, website, phone.
  4. Push leads:
     - unlinked contacts are upserted by email;
     - linked contacts whose local hash changed are updated;
     - deals are created or updated.
  5. Push notes, replies and answers once, as HTML-escaped notes.
- **Settings:** `saveHubspotSettings` checks the pipeline and stages against HubSpot. `suggestStageMap` (in `hubspot-stages.ts`) maps open stages by order and the closed stages by probability.
- **UI:** an `/integrations` page (nav item "Integrations") showing status, counts and the last error, with the switch, the pipeline, the stage mapping, Save and "Sync now".
- **Tests:**
  - unit: client request shapes, retries, statuses, pipelines and suggestion, note escaping;
  - DB, against an in-memory HubSpot: push of leads only, echo suppression, pull of a deal and a contact, an automatic stage event, a push of a MailOcean change, an unmapped stage kept on both sides, conflict resolution, a deal import;
  - e2e: the integrations page without a key, and a11y.
