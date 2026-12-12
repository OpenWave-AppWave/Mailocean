# Research: 012 HubSpot (read 2026-12-12)

## 1. Auth and scopes
- **Header:** `Authorization: Bearer <token>`, base URL `https://api.hubapi.com`. This is the same for legacy private-app tokens and service keys.
- **Inspect a token:** `POST /oauth/v2/private-apps/get/access-token-info` with body `{"tokenKey": "<token>"}`. It returns `{userId, hubId, appId, scopes[]}`. This endpoint is documented for legacy private apps.
- **Scopes to tick:**

| Need | Scope |
|---|---|
| Contacts read / write | `crm.objects.contacts.read`, `crm.objects.contacts.write` |
| Deals read / write | `crm.objects.deals.read`, `crm.objects.deals.write` |
| Owners | `crm.objects.owners.read` |
| Notes | `crm.objects.notes.write` (and `.read` if you read notes back) |
| Deal pipelines | `crm.objects.deals.read` |

- **Notes:** the create-note spec lists alternative scopes, and any one of them is enough. That list includes `crm.objects.contacts.write`, `crm.objects.deals.write` and `crm.objects.notes.write`. So contacts.write alone technically lets you create notes.
- **Pipelines:** there is no separate deal-pipeline scope. The get-pipelines spec accepts `crm.objects.deals.read` among its alternatives.
- **Errors:** a token missing a scope gets `403`. Sources: [private apps](https://developers.hubspot.com/docs/apps/legacy-apps/private-apps/overview.md), [service keys](https://developers.hubspot.com/docs/apps/developer-platform/build-apps/authentication/account-service-keys.md), [scopes](https://developers.hubspot.com/docs/apps/developer-platform/build-apps/authentication/scopes.md), [create note spec](https://developers.hubspot.com/docs/api-reference/latest/crm/activities/notes/create-note.md), [get pipelines spec](https://developers.hubspot.com/docs/api-reference/latest/crm/pipelines/get-pipelines.md).

## 2. Contacts
**Batch upsert:** `POST /crm/v3/objects/contacts/batch/upsert` (2026-09: `/crm/objects/2026-09/contacts/batch/upsert`).

Request (`idProperty` sits on each input):
```json
{"inputs":[{"id":"jane@x.com","idProperty":"email","properties":{"firstname":"Jane","phone":"+48…"}}]}
```
Optionally add `"objectWriteTraceId":"<unique>"` per input to get a `207` multi-status response.

Response `200`:
```json
{"status":"COMPLETE","results":[{"id":"123","new":true,"properties":{…},"createdAt":"…","updatedAt":"…","archived":false}],"startedAt":"…","completedAt":"…"}
```
- `207` adds `errors[]` and `numErrors`.
- Partial upserts are not supported when `idProperty` is `email`. The docs give only that warning, without saying what happens.
- **Batch size:** at most 100 records per request.

**Batch read:** `POST …/contacts/batch/read`
```json
{"properties":["email","jobtitle"],"idProperty":"email","inputs":[{"id":"a@b.com"}]}
```
- `idProperty` is only needed when the ids are emails rather than record IDs.
- Batch read cannot return associations.

**Single contact:**
- `GET …/contacts/{email}?idProperty=email`
- `PATCH …/contacts/{email}?idProperty=email`

**Property names:**

| Field | Property |
|---|---|
| Email | `email` |
| First name | `firstname` |
| Last name | `lastname` |
| Company | `company` |
| Job title | `jobtitle` |
| Website | `website` |
| Phone | `phone` (also `mobilephone`) |
| Lifecycle stage | `lifecyclestage` |
| Last modified | `lastmodifieddate` |

- `lifecyclestage` values: `subscriber`, `lead`, `marketingqualifiedlead`, `salesqualifiedlead`, `opportunity`, `customer`, `evangelist`.
- The lifecycle stage can only move forward. To move it back, clear it first by sending `""`. An empty string clears any property.

Source: [contacts guide](https://developers.hubspot.com/docs/api-reference/latest/crm/objects/contacts/guide.md), [upsert spec](https://developers.hubspot.com/docs/api-reference/latest/crm/objects/contacts/batch/upsert-contacts.md).

## 3. Search
**Endpoint:** `POST /crm/v3/objects/{contacts|deals|notes}/search`

**Which "last modified" property:**
- Contacts return `lastmodifieddate` by default.
- Deals and notes return `hs_lastmodifieddate`.
- Use those names in filters and sorts. [INFERENCE] Contacts also have `hs_lastmodifieddate`, but the documented default is `lastmodifieddate`.

Example:
```json
{"filterGroups":[{"filters":[{"propertyName":"hs_lastmodifieddate","operator":"GTE","value":"1700000000000"}]}],
 "sorts":[{"propertyName":"hs_lastmodifieddate","direction":"ASCENDING"}],
 "properties":["dealname","dealstage"],"limit":200,"after":"200"}
```
- Response: `{"total":N,"results":[…],"paging":{"next":{"after":"10"}}}`. When `paging.next` is absent there are no more pages.

**Limits:**
- Default page size 10, maximum **200** per page. The current docs, legacy v3 included, say 200, not 100.
- A query returns at most **10,000** results in total; paging past that gives a `400`.
- Rate limit: **5 requests per second per account**. Search responses carry **no** rate-limit headers.
- Request body at most 3,000 characters.
- Filters: up to 5 filterGroups, up to 6 filters per group, at most 18 filters in total.
- Only one sort rule per query.
- Values like `BETWEEN` and `GTE` timestamps are epoch milliseconds as strings.

**Delay before changes are searchable:** the docs only say it "may take a few moments", with no number. [INFERENCE] Re-query with a few minutes of overlap rather than using a strict `> lastSync`.

**Getting past 10,000:** move the date window forward instead of paging further. [INFERENCE]

Source: [CRM search](https://developers.hubspot.com/docs/api-reference/latest/crm/search-the-crm.md) (legacy v3 page shows the same limits).

## 4. Deals and associations
**Create:** `POST /crm/v3/objects/deals`
```json
{"properties":{"dealname":"X","amount":"1500.00","pipeline":"default","dealstage":"contractsent","hubspot_owner_id":"910901","closedate":"2019-12-07T16:50:06.678Z"},
 "associations":[{"to":{"id":301},"types":[{"associationCategory":"HUBSPOT_DEFINED","associationTypeId":3}]}]}
```
- `pipeline` and `dealstage` must be internal IDs, not labels. If `pipeline` is omitted, the default pipeline is used.

**Update:**
- `PATCH …/deals/{dealId}`
- `POST …/deals/batch/update` with `{"inputs":[{"id":"…","properties":{…}}]}`

**Association type IDs (HUBSPOT_DEFINED):**

| Direction | ID |
|---|---|
| Deal → contact | **3** |
| Contact → deal | **4** |
| Note → contact | **202** |
| Contact → note | 201 |
| Note → deal | 214 |
| Note → company | 190 |

**Associate an existing deal with a contact:**
- Without a label: `PUT /crm/objects/2026-09/deal/{dealId}/associations/default/contact/{contactId}`. [INFERENCE] The v4 equivalent is `/crm/v4/objects/deal/{dealId}/associations/default/contact/{contactId}`.
- With a type ID: `PUT …/deals/{dealId}/associations/contacts/{contactId}/3`.

**Read a deal's contacts:**
- Single deal: `GET /crm/objects/2026-09/deals/{dealId}/associations/contacts`, or `GET …/deals/{id}?associations=contacts`.
- Batch: `POST /crm/associations/2026-09/deals/contacts/batch/read` with `{"inputs":[{"id":"…"}]}`, up to 1,000 inputs. It returns `results[].from.id` and `results[].to[].toObjectId`, each with `associationTypes[{category,typeId,label}]`.
- Batch read of deals cannot return associations.

**Associations API limits:**
- Burst: 100 per 10 s on Free/Starter, 150 per 10 s on Pro/Enterprise.
- Daily: 500,000 on Pro/Enterprise.
- Batch create: up to 2,000 inputs.

Sources: [deals guide](https://developers.hubspot.com/docs/api-reference/latest/crm/objects/deals/guide.md), [associations guide](https://developers.hubspot.com/docs/api-reference/latest/crm/associations/associate-records/guide.md).

## 5. Pipelines
**Endpoint:** `GET /crm/v3/pipelines/deals` (2026-09: `/crm/pipelines/2026-09/deals`; `0-3` also works as the object type). Not paginated.

```json
{"results":[{"id":"default","label":"Sales Pipeline","displayOrder":0,"archived":false,"createdAt":"…","updatedAt":"…",
  "stages":[{"id":"closedwon","label":"Closed won","displayOrder":5,"metadata":{"isClosed":"true","probability":"1.0"},"archived":false,"writePermissions":"CRM_PERMISSIONS_ENFORCEMENT","createdAt":"…","updatedAt":"…"}]}]}
```
- `metadata` values are **strings**.
- In the audit example, a "Closed lost" stage had `isClosed:"false"`. Use `probability` together with `isClosed` to tell won from lost, and don't trust labels.
- The stage `id` is the value you write to `dealstage`.
- The audit example is sample data and may not match a live account. [INFERENCE]

Source: [pipelines guide](https://developers.hubspot.com/docs/api-reference/latest/crm/pipelines/guide.md), [spec](https://developers.hubspot.com/docs/api-reference/latest/crm/pipelines/get-pipelines.md).

## 6. Owners
**Endpoint:** `GET /crm/v3/owners` (2026-09: `/crm/owners/2026-09`). Query params: `email`, `limit`, `after`, `archived`. [INFERENCE] The guide doesn't show the query params; they come from the v3 reference.

```json
{"results":[{"id":"41629779","email":"a@b.com","type":"PERSON","firstName":"…","lastName":"…","userId":9586504,"userIdIncludingInactive":9586504,"createdAt":"…","updatedAt":"…","archived":false,"teams":[{"id":"368389","name":"Sales Team","primary":true}]}]}
```
- Use `id`, not `userId`, as `hubspot_owner_id`.
- Archived owners have `userId: null`.

Source: [owners guide](https://developers.hubspot.com/docs/api-reference/latest/crm/owners/guide.md).

## 7. Notes
**Create:** `POST /crm/v3/objects/notes`
```json
{"properties":{"hs_timestamp":"2026-12-12T10:00:00Z","hs_note_body":"…","hubspot_owner_id":"…"},
 "associations":[{"to":{"id":581751},"types":[{"associationCategory":"HUBSPOT_DEFINED","associationTypeId":202}]}]}
```
- `hs_timestamp` is required; ISO string or epoch milliseconds both work.
- `hs_note_body` is capped at 65,536 characters.

**Associate later:** `PUT …/notes/{noteId}/associations/contact/{contactId}/202`. The type can also be written as `note_to_contact`.

Source: [notes guide](https://developers.hubspot.com/docs/api-reference/latest/crm/activities/notes/guide.md).

## 8. Rate limits and errors
These apply to legacy private apps, privately distributed apps and service keys.

| Tier | Burst | Daily (shared by the account) |
|---|---|---|
| Free / Starter | 100 per 10 s per app | 250,000 |
| Professional | 190 per 10 s per app | 625,000 |
| Enterprise | 190 per 10 s per app | 1,000,000 |
| With API Limit Increase | 250 per 10 s (the private-apps page says 200) | +1,000,000 |

- The daily limit resets at midnight in the account's time zone.
- Search has its own limit (5 requests per second).

**Rate-limit headers** (on all non-search responses):
- `X-HubSpot-RateLimit-Daily`, `X-HubSpot-RateLimit-Daily-Remaining` (not sent for OAuth tokens)
- `X-HubSpot-RateLimit-Interval-Milliseconds`, `X-HubSpot-RateLimit-Max`, `X-HubSpot-RateLimit-Remaining`
- `X-HubSpot-RateLimit-Secondly*` still appear but are deprecated.

**Retry-After:** not documented for normal CRM `429`s. It is documented only for `477` (migration in progress, in seconds) and for the webhooks-journal APIs. [INFERENCE] Back off using `Interval-Milliseconds` or an exponential delay.

**`429` body:**
```json
{"status":"error","message":"You have reached your daily limit.","errorType":"RATE_LIMIT","correlationId":"…","policyName":"DAILY","requestId":"…"}
```
`policyName` is `DAILY` or `TEN_SECONDLY_ROLLING`.

**General error body:**
```json
{"status":"error","message":"…","category":"VALIDATION_ERROR","subCategory":"…","correlationId":"…","errors":[{"message":"…","code":"INVALID_INTEGER","context":{"propertyName":["discount"]}}],"context":{…}}
```
- Treat every field as optional when parsing.
- `423 Locked` comes from high-volume upserts; wait at least 2 s before retrying.
- `502`, `503` and `504`: pause a few seconds and retry.

Sources: [usage guidelines](https://developers.hubspot.com/docs/developer-tooling/platform/usage-guidelines.md), [error handling](https://developers.hubspot.com/docs/api-reference/error-handling.md).

## 9. Webhooks
- **Legacy private apps:** webhooks are supported and set up in the UI only, with a **target URL** (up to 1,000 subscriptions). Delivery runs up to 10 requests at once, with up to 100 events per request. Requests are signed with `X-HubSpot-Signature` using the app's client secret. Retries happen up to 10 times over 24 h, triggered by a 5 s timeout or any 4xx/5xx response. You can no longer create a new legacy private app, so this only helps if one already exists.
- **Service keys:** cannot receive webhooks.
- **Project-based app** (`webhooks/*-hsmeta.json`): needs `settings.targetUrl`, which must be a **publicly available URL**.
- **Webhooks journal API (2026-09):** a pull-based alternative that needs no public URL. You poll `/webhooks-journal/journal/2026-09/...`, which keeps 3 days of history. It requires a project app with a client-credentials OAuth token plus `developer.webhooks_journal.*` scopes, and its rate limits are separate.
- For MailOcean, which is publicly reachable at mailocean.appwave.dev, a normal webhook endpoint is feasible. Polling with search on last-modified dates is the simplest route and needs no app at all. [INFERENCE]

Sources: [legacy private app webhooks](https://developers.hubspot.com/docs/apps/legacy-apps/private-apps/create-and-edit-webhook-subscriptions-in-private-apps.md), [configure webhooks](https://developers.hubspot.com/docs/apps/developer-platform/add-features/configure-webhooks.md), [webhooks journal](https://developers.hubspot.com/docs/api-reference/latest/webhooks-journal/guide.md), [sunset changelog](https://developers.hubspot.com/changelog/legacy-private-app-creation-sunset), [versioning changelog](https://developers.hubspot.com/changelog/introducing-date-based-api-versioning).

---
Not checked: no live API calls were made. The exact v4 path strings, the owners query params and the search-indexing delay are marked [INFERENCE] above. The main open risk is the token type: confirm whether the owner has an existing legacy private app or will create a Service Key.