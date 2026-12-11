# Actions: 004

| Action | Input | Result / errors |
|---|---|---|
| `saveProductAction` | id?, name, description, url, benefits | `{ id }`; `product_exists`, `invalid_product` |
| `deleteProductAction` | id | |
| `createCampaignAction` | name, productId? | `{ id }` |
| `updateCampaignSettingsAction` | id, name, productId?, audience | |
| `saveSequenceAction` | id, steps[{ id?, delayDays, variants[{ id?, subject, body }] }] | `invalid_sequence` |
| `saveAudienceAction` | id, listIds[], mailboxIds[] | `invalid_list`, `invalid_mailbox` |
| `saveScheduleAction` | id, timeZone, sendDays[], windowStart, windowEnd, dailyNewLimit, businessDays, stopOnCompanyReply | `invalid_schedule` |
| `deleteCampaignAction` | id | |
| `previewAction` | campaignId, contactId, mailboxId? | rendered steps |
| `searchAudienceAction` | campaignId, q | ≤ 20 contacts |
| `aiDraftAction` | campaignId, steps (1–5), language (pl/en) | steps; `ai_not_configured`, `ai_failed`, `rate_limited`, `no_product` |
