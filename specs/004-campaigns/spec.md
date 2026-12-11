# Feature Specification: Campaigns, Sequences and Products

**Feature Branch**: `feature/004-campaigns`

**Created**: 2026-12-11

**Status**: Draft

**Input**: "Campaigns and sequences." Owner's answers: 004 builds and validates campaigns (draft only); launching and sending are 005. A product/service catalogue chosen per campaign. Plain-text messages with the mailbox signature. Variables with fallbacks, spintax, and A/B variants per step. Follow-ups in the same thread by default (optional new subject per step); a reply stops the contact's sequence; optional campaign setting: a reply from anyone at the same company domain stops the sequence for the whole company. Several mailboxes per campaign with rotation (a contact stays with one mailbox); sending window (days, hours, time zone; default Mon–Fri 9–17 Europe/Warsaw); daily limit of new contacts per campaign; optional delays counted in business days. An "AI draft" button writes a sequence from the product and audience description. Acceptance: "I create a campaign for a product, 3 steps with follow-ups, choose a list and 2 mailboxes, and see the email preview for a specific contact with variables filled in and warnings about gaps."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Product catalogue (Priority: P1)

Members keep a catalogue of products and services: name, description, link and key benefits. Campaigns refer to one product; the AI draft and (006) reply classification use its description.

**Acceptance Scenarios**:

1. **Given** the products page, **Then** members create, edit and delete products; names are unique (case-insensitive).
2. **Given** a product used by campaigns, **When** it is deleted after confirmation, **Then** the campaigns remain without a product.

---

### User Story 2 - Build a sequence (Priority: P1)

A member creates a campaign (name, product, audience description) and writes the sequence: ordered steps, each with a delay after the previous step and one or more A/B variants (subject and plain-text body). The first step needs a subject; a follow-up without a subject is sent as a reply in the same thread ("Re: …").

**Independent Test**: Create a campaign with three steps (0, 3, 5 days), add a B variant to step 1, reorder and remove a step, save, reload: the sequence is unchanged.

**Acceptance Scenarios**:

1. **Given** the editor, **Then** steps can be added, removed and moved; each step has a delay in days (the first step's delay is 0, meaning "at launch"); up to 10 steps and 5 variants per step.
2. **Given** a body, **Then** variables can be inserted from a picker: contact fields (first name, last name, company, job title, website, phone, email), custom fields found in the campaign's lists, and the sender's name; each variable may have a fallback: `{{firstName|there}}`.
3. **Given** spintax `{Hi|Hello}`, **Then** each contact gets one option, chosen deterministically per contact and step.
4. **Given** an unknown variable or unbalanced braces, **Then** the editor shows the problem on the step and the campaign is not ready (braces without `|` are literal text).
5. **Given** "AI draft", **When** the member picks a number of steps and language, **Then** a draft is generated from the product and audience description and placed in the editor for review; nothing is saved or sent until the member saves; no contact data is sent to the AI provider.

---

### User Story 3 - Audience, mailboxes and schedule (Priority: P1)

**Acceptance Scenarios**:

1. **Given** the campaign, **Then** the member selects one or more contact lists and sees how many contacts will be included (deduplicated across lists, excluding invalid and blocked addresses).
2. **Given** the campaign, **Then** the member selects one or more mailboxes; paused or failing mailboxes are flagged.
3. **Given** the schedule, **Then** the member sets sending days, start and end time, time zone (default Mon–Fri 09:00–17:00 Europe/Warsaw), the daily limit of new contacts (default 50), whether delays count business days (Mon–Fri), and whether a reply stops the sequence for the whole company domain.

---

### User Story 4 - Preview and readiness (Priority: P1)

**Acceptance Scenarios**:

1. **Given** a contact from the audience (searchable) and a mailbox, **Then** every step and variant is shown as it would be sent: subject (follow-ups as "Re: <first subject>" unless they have their own), body with variables and spintax resolved and the mailbox signature appended.
2. **Given** a variable without a fallback and without a value for the previewed contact, **Then** the preview highlights it.
3. **Given** the readiness checklist, **Then** it lists: at least one step; a subject on step 1; every variant has a body; no template errors; at least one list with sendable contacts; at least one active, working mailbox; a valid schedule; and, per variable without fallback, how many audience contacts lack a value. A campaign with all required items is "Ready"; launching comes in 005.

---

### User Story 5 - Campaign list (Priority: P2)

**Acceptance Scenarios**:

1. **Given** the campaigns page, **Then** it shows name, product, status (Draft), audience size, number of mailboxes, number of steps and readiness.
2. **Given** a campaign, **When** a member deletes it after confirmation, **Then** it and its sequence are removed; lists, contacts, products and mailboxes stay.

### Edge Cases

- Removing a list, mailbox or product used by a campaign removes it from the campaign (no broken references).
- Two members editing the same sequence: the last save wins (internal team; acceptable).
- Sending window end must be after start; at least one day; time zone must be a valid IANA zone.
- Subjects never contain line breaks; rendered values with line breaks are joined with spaces in subjects.

## Requirements *(mandatory)*

- **FR-001** Products: name (unique, ≤ 100), description (≤ 4,000), link (http/https, ≤ 500), benefits (≤ 2,000).
- **FR-002** Campaign: name (≤ 120), product (optional), audience description (≤ 2,000), status `draft`.
- **FR-003** Sequence: 1–10 steps; delay 0–60 days (first step 0); 1–5 variants per step; subject ≤ 200; body ≤ 10,000.
- **FR-004** Template language: `{{field}}`, `{{field|fallback}}`, spintax `{a|b|c}` (nesting allowed); deterministic choices per contact and step; nothing else is interpreted.
- **FR-005** Schedule fields and defaults as in US3.
- **FR-006** Readiness computed on read, not stored.
- **FR-007** AI draft: OpenAI Responses API with a JSON schema, model from `OPENAI_MODEL` (default `gpt-6-luna`, the cheapest current model), 60 s timeout, at most 10 drafts per member per hour.
- **FR-008** PL/EN for all strings.

## Security Requirements

- **SR-301** `requireMember` on every page and action.
- **SR-302** Server-side validation of every field and of sequence size; ids validated; lists/mailboxes/products must exist.
- **SR-303** The template engine only substitutes text; it never evaluates expressions, reads object properties beyond the contact field map, or produces HTML. Subjects are stripped of CR/LF (header injection).
- **SR-304** AI: only product and audience text, never contact data, is sent; the key stays on the server; errors are mapped to codes without echoing the provider's response; output is validated against the schema and size limits before use; rate limited per member.
- **SR-305** Database errors that may carry content go through `withoutQueryValues`.

## Clarifications

### Session 2026-12-11

- Split → 004 builds, 005 launches. Products → catalogue. Format → plain text. Personalisation → variables, spintax, A/B variants. Follow-ups → same thread, reply stops contact, optional stop for the whole company. Schedule → rotation, window, daily new-contact limit, business-day delays. AI → draft generator.

## Out of Scope

- Launch, sending, unsubscribe footer, DKIM signing (005). Reply detection (006). Statistics and A/B winner (007).
- HTML email, attachments, images, link tracking, open tracking (excluded by the project).
- Public holidays in business-day counting; per-contact AI personalisation.
