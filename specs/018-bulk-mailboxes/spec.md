# 018 Add many mailboxes at once

## Why

The owner needs to connect many sending mailboxes (dozens of SMTP/IMAP accounts) without filling in the form once per mailbox.

## Decisions (owner asked for bulk adding; details decided by the agent)

1. **Mailboxes → Add many**: paste rows or pick a CSV file (up to 200 mailboxes, 1 MB). It is parsed in the browser, like the contact import, and the whole file is never uploaded.
2. **Columns are recognised by name**:
   - Polish and English names, and Instantly's export (separate SMTP/IMAP login and password columns, first and last name);
   - required: email and password;
   - optional: login (defaults to the address), sender name (defaults to first plus last name, else a name made from the address), SMTP/IMAP host and port, daily limit.
3. **Servers missing from a row** are discovered exactly as when adding one mailbox. Microsoft 365 is refused. A domain without discoverable servers needs them in the file.
4. **Preview before anything is tested**: every row shows its first problem (no or invalid address, no password, repeated address, different SMTP and IMAP logins, invalid port or limit). Passwords are never shown.
5. **Options for the whole import**: a default daily limit (rows may set their own), minutes between sends, and optionally turning warm-up on (20 a day, 30% replies).
6. **Connecting**:
   - every row goes through the same server-side path as the form (`addMailbox`): validation, provider cap, the SMTP and IMAP login test through the network guard, the encrypted password, the domain created with a DKIM key;
   - DNS is checked once per domain per 10 minutes;
   - two rows run at a time, each row shows its result, and a progress bar tracks the import;
   - "Try again" re-sends the failed rows; the page warns before closing mid-import.
7. **Abuse budget**: bulk rows have their own rate limit (30 a minute per member, since one row is one login test). When it is hit, the browser waits 15 s and retries that row. The single form keeps its 10 a minute.

## Security requirements

- SR-1801: each row is re-validated on the server (zod: address, hostname, port, limit, password length), the same as the form.
- SR-1802: every connection uses `resolvePublicHost` + `assertMailPort` through `testConnection`. A stored password is only sent to the server it was saved for.
- SR-1803: passwords travel once per row to the server action, are stored only encrypted, and are never logged or returned. Database errors are wrapped in `withoutQueryValues`.

## Acceptance

- Pasting rows with good and bad mailboxes connects the good ones, explains each failure next to its row, and lists the connected mailboxes on the Mailboxes page.
- The import from Instantly's CSV export is recognised without editing the file (when SMTP and IMAP use one login).
