# Research: 004 Campaigns

- **D1 Template engine: own, ~80 lines.** Handlebars/Liquid/Mustache bring helpers, partials and property access that are unnecessary and widen the attack surface (SR-303). Grammar: `{{name}}` / `{{name|fallback}}` and spintax `{a|b}` with nesting. Variables are cut out first (placeholders) so a `|` inside a fallback is not taken as spintax and contact values are never parsed as template syntax.
- **D2 Deterministic choices.** FNV-1a hash of `contactId:stepId:variantId:n` drives spintax choices, so preview equals what 005 will send and re-renders are stable.
- **D3 Threading.** Follow-ups without a subject reuse "Re: " + the rendered first subject; 005 sets `In-Reply-To`/`References`. Gmail threads by subject + references.
- **D4 Storage.** Steps and variants in tables with stable UUIDs (005 records sends per variant; 007 compares variants). Saving the editor diffs by id: update kept rows, insert new, delete removed, in one transaction.
- **D5 Plain text.** Cold-email deliverability guidance favours plain text; links are left as text (mail clients auto-link). The mailbox signature is appended after a blank line.
- **D6 AI.** OpenAI Responses API via `fetch` (no SDK dependency) with `text.format: json_schema` (strict). Model default `gpt-6-luna` (cheapest current model, $0.10/$0.50 per 1M tokens; owner's choice), overridable by `OPENAI_MODEL`. Prompt contains product name/description/benefits/link, audience description, language, step count; instructions forbid inventing facts and ask to use variables `{{firstName|…}}`, `{{company}}`.
- **D7 Audience size.** One SQL count over `contact_list_member` joined to `contact`, distinct contacts, excluding `email_status = 'invalid'` and blocked addresses (same `blockedSql` as 003).
- **D8 Time zones.** `Intl.supportedValuesOf("timeZone")` for the picker and validation.
