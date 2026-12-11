# Server Actions and routes: 003

All require an active member. Results: `{ ok: true, … } | { ok: false, error }`.

| Action | Input | Result |
|---|---|---|
| `startImportAction` | `{ fileName, listId? , newListName? }` | `{ importId, listId }`; errors `list_exists`, `invalid_list` |
| `importChunkAction` | `importId, rows[] (≤500)` row = `{ line, email, firstName?, …, custom? }` | `{ created, updated, invalid, skipped: { line, email, reason }[] }`; `import_too_large`, `import_finished` |
| `finishImportAction` | `importId` | `{ ok }` |
| `createContactAction` / `updateContactAction` | fields + custom | `{ id }`; `already_exists` (+ `existingId`) |
| `bulkContactsAction` | `{ ids[] ≤ 500, op: add_to_list|remove_from_list|delete, listId?, block? }` | `{ count }` |
| `deleteContactAction` | `id, block` | `{ ok }` |
| `createListAction` / `renameListAction` / `deleteListAction` | name / id | `list_exists` |
| `addSuppressionsAction` | `lines[] (≤ 1000)` | `{ added, existing, invalid: string[] }` |
| `removeSuppressionAction` | `id` | `{ ok }` |
| `GET /contacts/export?list=<uuid>` | | `text/csv; charset=utf-8` attachment |
