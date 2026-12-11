# Quickstart: 003

1. `pnpm install`, `docker compose up --build -d --wait`, `pnpm db:migrate`.
2. Sign in → Contacts → Import → choose `e2e/fixtures/contacts-cp1250.csv` → new list "Test" → Import.
3. Summary shows added / skipped; Contacts filtered by "Test" shows the rows.
4. Blocklist: add `competitor.example`; re-import — those rows are skipped as blocked.
5. Export → open in Excel: Polish characters and columns correct.
