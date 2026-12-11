# Notes: 003 Contacts, Lists and Blocklist

## Result

- CSV import in the browser (papaparse): UTF-8 or Windows-1250, comma/semicolon/tab, quoted fields; header guessing (PL/EN) with editable mapping and sample values; chunks of ≤ 500 rows / 512 KB; progress; summary with skipped rows and reasons.
- Fill rule on known addresses (existing values and custom keys win); duplicates inside a file merged; blocklisted addresses and domains skipped; domains without MX/A (or null MX) stored as "invalid address".
- Contacts page: search, list and status filters, 50 per page, bulk add to list / remove from list / delete (with optional block); manual add/edit with custom fields and lists; delete with "also block".
- Lists: create, rename, delete (contacts stay). Blocklist: paste or load a file, search, remove; "blocked" is computed, so removal unblocks at once.
- Export: UTF-8 BOM, `;`, formula neutralisation, logged with member id and row count.

## Shortcuts and accepted risks

- Export and search scale with the whole base (in-memory CSV, `ILIKE` without trigram index): fine at internal-team scale; stream and index if the base grows into hundreds of thousands.
- Contacts table scrolls horizontally on phones (status and lists off-screen); the tool is used on desktops.
- A list deleted while someone saves a contact on it gives a generic error (FK violation), without data in logs.
- Mailbox actions do not use `withoutQueryValues` yet; their bound values are team mailbox addresses and ciphertext.

## Security gate

- Semgrep (`p/typescript`, `p/nodejs`, `p/secrets`, `p/owasp-top-ten`, `p/react`): 0 findings. `pnpm audit`: only the accepted esbuild (dev) advisory; papaparse 5.7.1 MIT, no dependencies.
- Independent review: 0 critical/high, 2 medium, 4 low. Fixed:
  - M1 contact data in logs when a bulk write fails: NUL and lone surrogates made storable in the schemas, rows sorted before upsert (no deadlock between concurrent imports), failed chunk logs only the Postgres code and releases its reserved rows; `withoutQueryValues` strips bound values from Drizzle errors at the contacts action boundary.
  - M2 DNS lookups unbounded across requests: process-wide 10-slot semaphore with direct hand-off, 60 s budget per call with resolver cancel, LRU cache.
  - L1 huge page numbers (clamped), L3 private zones and `.arpa` never queried, L4 import chunks accepted only from the import's author.
  - L2 accepted (above). Export `'` prefix kept per OWASP.
- Recheck: all pass.
- Found while testing: `select` inside a wrapping `label` got the option texts in its accessible name (switched to explicit labels); PL delete button's visible text was not part of its accessible name (axe `label-content-name-mismatch`).
