# Quickstart: Mailboxes

1. `docker compose up --build -d --wait` (starts GreenMail at `greenmail` for local tests).
2. Mailboxes → Add → `jan@example.test` with host `greenmail` (allowed only locally) → Save → status OK.
3. Add a real Gmail address with an app password → servers proposed automatically → OK.
4. Domains → the Gmail domain → copy the DKIM TXT record → publish → Check DNS → DKIM OK.
5. Try host `db` or `127.0.0.1` → "address not allowed"; port 22 → "port not allowed".
