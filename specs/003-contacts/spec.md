# Feature Specification: Contacts, Lists and Blocklist

**Feature Branch**: `feature/003-contacts`

**Created**: 2026-12-11

**Status**: Draft

**Input**: "Contacts with CSV import." Owner's answers: contacts grouped into named lists (a contact can be on many lists; campaigns will pick lists); on import a known address only gets its empty fields filled and is added to the list; a global blocklist of addresses and whole domains now (manual and from a file), which import respects and 005 unsubscribe will feed; standard fields plus any extra CSV columns kept as custom fields (template variables in 004); syntax check plus a per-domain mail server (MX) check, addresses without one are stored as invalid and left out of campaigns; deleting a contact erases it, with an option to also block the address; export to CSV, manual add and edit, bulk actions; up to 50,000 rows per import. Acceptance: import an Excel CSV with Polish characters and semicolons, see a summary (added / updated / skipped with reasons) and the contacts on the list.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Import contacts from a CSV file (Priority: P1)

A member picks a CSV file exported from Excel, Google Sheets or a CRM and a target list (existing or new). MailOcean reads the file in the browser, detects the delimiter and encoding, guesses which column is which, shows a preview, and lets the member correct the mapping. Importing shows progress and ends with a summary.

**Why this priority**: Campaigns need recipients; most come from spreadsheets.

**Independent Test**: Import a semicolon-separated Windows-1250 file with Polish names into a new list; the summary and the list match the file.

**Acceptance Scenarios**:

1. **Given** a CSV in UTF-8 (with or without BOM) or Windows-1250, separated by commas, semicolons or tabs, **Then** it is read correctly, including quoted fields with delimiters and line breaks.
2. **Given** headers such as "E-mail", "Imię", "Nazwisko", "Firma", "Stanowisko", "WWW", "Telefon" (or English equivalents), **Then** the mapping is proposed automatically; any other column is proposed as a custom field named after its header; the member can change each column to any field or "skip".
3. **Given** no column mapped to e-mail, **Then** import cannot start.
4. **Given** the import runs, **Then** a progress indicator shows processed rows, and at the end a summary shows added, updated, and skipped rows, with the row number, address and reason for each skipped row (invalid address, blocked, duplicate of an earlier row is merged, not skipped).
5. **Given** an address already in the base, **Then** only its empty fields are filled from the file (existing values and custom fields are kept), and it is added to the list.
6. **Given** an address or domain on the blocklist, **Then** the row is skipped with reason "blocked".
7. **Given** an address whose domain has no mail server, **Then** the contact is stored, marked "invalid address", and counted in the summary.
8. **Given** a file over 50,000 data rows or over 20 MB, **Then** it is refused before anything is imported.

---

### User Story 2 - Browse and manage contacts (Priority: P1)

Members see all contacts (shared team base) with search, list filter and address status, page by page. They can add a contact by hand, edit one, select many and add them to a list, remove them from the current list, or delete them.

**Independent Test**: Search for a name, filter by list, edit a contact, bulk-add three contacts to another list.

**Acceptance Scenarios**:

1. **Given** the contacts page, **Then** it shows e-mail, name, company, lists, address status (valid / invalid / blocked) and when it was added, 50 per page, newest first.
2. **Given** a search term, **Then** contacts whose e-mail, first name, last name or company contain it are shown.
3. **Given** a list filter, **Then** only members of that list are shown, and the bulk action "remove from this list" is available.
4. **Given** a manual add with an address already in the base, **Then** it is refused with a link to the existing contact.
5. **Given** a contact, **When** a member edits standard or custom fields, **Then** changes are saved; the e-mail can be changed only to an address not already in the base.
6. **Given** a selection, **Then** "add to list", "remove from list" and "delete" apply to all selected contacts.

---

### User Story 3 - Lists (Priority: P1)

Lists group contacts for campaigns. Members create, rename and delete lists and see their size.

**Acceptance Scenarios**:

1. **Given** the lists page, **Then** each list shows its name, number of contacts, who created it and when.
2. **Given** a list name already used (case-insensitive), **Then** creating or renaming to it is refused.
3. **Given** a list is deleted after confirmation, **Then** its contacts stay in the base and on their other lists.

---

### User Story 4 - Blocklist (Priority: P1)

A global "do not contact" list of addresses and whole domains (competitors, customers, people who asked not to be contacted). Import skips blocked addresses; campaigns (004/005) will never send to them; unsubscribes (005) will add to it.

**Acceptance Scenarios**:

1. **Given** the blocklist page, **When** a member pastes addresses and domains (one per line, `firma.pl` or `@firma.pl` for a domain) or loads them from a file, **Then** valid entries are added, duplicates ignored, invalid lines reported.
2. **Given** a blocked address or domain, **Then** matching contacts show "blocked" in the contact list.
3. **Given** an entry, **When** a member removes it, **Then** matching contacts are no longer shown as blocked.

---

### User Story 5 - Delete and export (Priority: P2)

**Acceptance Scenarios**:

1. **Given** a contact deletion, **Then** the confirmation offers "also block this address"; deletion removes the contact's data and list memberships permanently; with the option checked the address is added to the blocklist so a later import skips it.
2. **Given** the contacts page (optionally filtered by list), **When** a member exports, **Then** a CSV (UTF-8 with BOM, semicolon-separated, opens correctly in Polish Excel) with standard fields, custom fields, lists and status is downloaded; cell values that Excel would treat as formulas are neutralised.

### Edge Cases

- Duplicate addresses inside one file are merged (first non-empty value wins per field).
- Upper/lower case and surrounding spaces in addresses are normalised; the stored address is lower case.
- Rows that are completely empty are ignored; rows with an empty e-mail are skipped with a reason.
- A DNS timeout for a domain does not mark addresses invalid (unknown is treated as valid).
- Custom field names are normalised to a safe key (letters, digits, underscore, max 40 chars); at most 30 custom fields per contact; values up to 500 characters.
- Two members importing at the same time into the same list: both succeed; the same address imported concurrently ends up as one contact.

## Requirements *(mandatory)*

- **FR-001** Contacts are unique by normalised e-mail across the team.
- **FR-002** Standard fields: e-mail, first name, last name, company, job title, website, phone; plus custom fields (key → text).
- **FR-003** Import is parsed in the browser; rows are sent to the server in chunks and validated there again.
- **FR-004** Import fill rule: existing non-empty values win; custom fields from the file are added only for keys the contact does not have.
- **FR-005** Each import records who ran it, when, file name, target list and counts.
- **FR-006** Address status: `valid` or `invalid` (syntax passes but the domain has no MX/A record or a null MX); "blocked" is derived from the blocklist, not stored on the contact.
- **FR-007** Lists: unique names (case-insensitive); many-to-many with contacts.
- **FR-008** Blocklist entries: `email` or `domain`, unique; domain entries match the address's domain exactly (no subdomains).
- **FR-009** Delete contact = hard delete of the row and memberships; optional blocklist entry.
- **FR-010** Export as described in US5.
- **FR-011** All strings in Polish and English.

## Security Requirements

- **SR-201** Every page, action and the export route requires an active member (`requireMember`).
- **SR-202** The server re-validates every imported row: e-mail syntax and length (≤ 254), field lengths (≤ 500), custom field keys and count, chunk size (≤ 500 rows), and the per-import cap (50,000 rows); client checks are convenience only.
- **SR-203** Export neutralises formula injection: values starting with `=`, `+`, `-`, `@`, tab or carriage return are prefixed with `'`; fields are quoted.
- **SR-204** Contact data is never rendered as HTML and never logged; logs carry ids and counts only.
- **SR-205** MX lookups use a 3 s timeout, at most 10 concurrent lookups, and a per-process cache; only DNS queries are made for imported domains, never connections.
- **SR-206** Deletion is permanent (no soft delete); the import record keeps counts and file name only, no row data.
- **SR-207** Exports are logged with member id and row count (accountability for bulk personal data access).
- **SR-208** Ids in actions and routes are validated as UUIDs; list and search parameters are bound, never interpolated into SQL.

### Abuse cases

- A compromised member exports the whole base: allowed by design (shared team), logged per SR-207.
- A crafted file with huge cells or millions of rows to exhaust memory or the database: capped on the client and enforced on the server (SR-202).
- A CSV cell `=HYPERLINK(...)` that executes when a colleague opens the export: neutralised (SR-203).
- Imported domains used to make the server query internal DNS names: only MX/A queries, results reduced to valid/invalid, never shown raw (SR-205).

## Clarifications

### Session 2026-12-11

- Grouping → named lists. Duplicates → fill empty fields only. Blocklist → in this feature, addresses and domains. Fields → standard + custom. Verification → syntax + MX, invalid stored and excluded later. Erasure → hard delete with optional block. Extras → export, manual add/edit, bulk actions. Limit → 50,000 rows per import.

## Out of Scope

- Tags, segments by field value, contact activity timeline (comes with 005/006).
- Paid e-mail verification services, SMTP mailbox probing (RCPT TO), catch-all detection.
- CRM integrations, Google Sheets import, XLSX files (save as CSV).
- Legal-basis field per contact.
