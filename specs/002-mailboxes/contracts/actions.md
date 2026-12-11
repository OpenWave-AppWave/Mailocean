# Contracts: Mailboxes and Domains

All actions start with `requireMember()`; inputs validated with zod; results `{ ok: true, … } | { ok: false, error }`.

| Action | Input | Errors | Effect |
|---|---|---|---|
| `discoverMailboxAction` | email | `invalid_email`, `microsoft_unsupported`, `already_connected` | returns proposed settings + provider (no secrets) |
| `createMailboxAction` | settings + password | validation codes, connection codes, `already_connected`, `rate_limited` | tests SMTP+IMAP, creates domain (with DKIM) if new, stores mailbox, runs domain DNS check |
| `updateMailboxAction` | id + settings + optional password | same | re-tests when host/port/username/password changed |
| `testMailboxAction` | id | `not_found`, `rate_limited` | tests and updates status |
| `setMailboxPausedAction` | id, paused | `not_found` | toggles |
| `deleteMailboxAction` | id | `not_found` | deletes row (password gone) |
| `checkDomainAction` | domainId | `not_found` | runs DNS + blocklist checks |
| `updateDomainAction` | domainId, dmarcReportEmail | `invalid_email` | stores rua |

Connection error codes: `wrong_password`, `host_not_found`, `connection_refused`, `tls_error`, `timeout`, `address_not_allowed`, `port_not_allowed`, `connection_failed`.

Worker jobs: `mailbox-health` (every 6 h), `domain-dns` (daily).
