# Quickstart: Team Login

Validates the feature end to end on the local stack.

```sh
# .env needs POSTGRES_PASSWORD, DATABASE_URL, BETTER_AUTH_SECRET, BETTER_AUTH_URL=http://localhost:3000
docker compose up --build -d --wait          # web applies migrations, then serves; worker waits for web
docker compose exec web node cli.mjs create-member --email ola@example.com --name "Ola"
# type a 12+ character password twice
```

1. Open http://localhost:3000 → redirected to `/sign-in`. Sign in as Ola → shell with "Ola" in the account menu.
2. Team → "Invite" `jan@example.com` → copy the link. Open it in a private window, set name and password → signed in as Jan; open the link again → "invite no longer valid".
3. As Ola: Team → Jan → "Set temporary password" → copy the generated password. Jan's window: next click → sign-in. Jan signs in with the temporary password → `/new-password` → sets a new one → shell.
4. As Ola: Team → Jan → "Deactivate". Jan's window: next click → sign-in; Jan's sign-in fails with the generic message. Reactivate → Jan can sign in.
5. Account → language English → whole UI in English after reload; theme dark/light/system.
6. Four wrong passwords within 10 s → the 4th shows "too many attempts".

Automated: `pnpm lint && pnpm typecheck && pnpm test && pnpm test:e2e` (stack running).
