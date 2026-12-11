# MailOcean

Open-source cold email outreach tool: connect SMTP/IMAP mailboxes, run campaigns with sequences and follow-ups, classify replies with AI and build a lead base. Work in progress.

## Stack

Next.js (App Router) and a separate Node worker, PostgreSQL with Drizzle ORM, pg-boss for jobs, better-auth for sign-in, next-intl for Polish and English. One Docker image runs both the web app and the worker.

## Run with Docker

```sh
cp .env.example .env   # set POSTGRES_PASSWORD (hex) and use it in DATABASE_URL; set BETTER_AUTH_SECRET (openssl rand -base64 32)
docker compose up --build
```

The app listens on http://localhost:3000 and reports its status at `/api/health`. Locally, `compose.override.yaml` adds Postgres and the port mappings. The web container applies database migrations before it starts.

## First account

There is no public sign-up. Create the first member inside the web container; the password is prompted twice and never passed as an argument:

```sh
docker compose exec web node cli.mjs create-member --email you@example.com --name "Your Name"
```

Further members are invited from the Team page with one-time links (valid 48 hours). A member who forgot their password gets a temporary one from a teammate on the same page.

## Deploy

`compose.yaml` alone is the production stack (web + worker). It needs `DATABASE_URL` pointing at an existing Postgres, `BETTER_AUTH_SECRET`, `ENCRYPTION_KEYS` and `BETTER_AUTH_URL` (the public URL, used for invite links and secure cookies). The reference deployment runs on Coolify with the Docker Compose build pack (`/compose.yaml`) and a Coolify-managed Postgres; create the first member from the web container's terminal.

## Environment variables

| Name | Meaning |
|---|---|
| `DATABASE_URL` | Postgres connection string for web and worker |
| `POSTGRES_PASSWORD` | Local compose only: password of the bundled Postgres (hex, embedded in `DATABASE_URL`) |
| `BETTER_AUTH_SECRET` | Session signing secret, at least 32 random characters |
| `BETTER_AUTH_URL` | Public URL of the app (web and worker); invite links, unsubscribe links and secure cookies derive from it |
| `OPENAI_API_KEY` | OpenAI key for AI sequence drafts and, later, reply classification; without it the AI draft button reports that AI is not configured |
| `OPENAI_MODEL` | Optional model for AI drafts (default `gpt-6-luna`) |
| `ENCRYPTION_KEYS` | Keys for mailbox passwords, DKIM private keys and unsubscribe-link signatures (web and worker): `id:base64(32 bytes)`, comma-separated, first one encrypts (rotation: put the new key first, keep the old ones) |
| `SPAMHAUS_DQS_KEY` | Optional free Spamhaus DQS key; without it the Spamhaus DBL check shows "No DQS key" |

`.env.example` lists them; keep real values in the gitignored `.env`.

## Develop on the host

```sh
pnpm install
docker compose up -d db
pnpm db:migrate   # apply migrations to the compose database
pnpm dev          # web app
pnpm dev:worker   # worker
```

## Test

```sh
pnpm lint && pnpm typecheck
pnpm test         # unit tests (Vitest)
pnpm test:smoke   # smoke tests against a running app (BASE_URL, default http://localhost:3000)
pnpm test:e2e     # full end-to-end suite (Playwright)
```

## License

[MIT](LICENSE)
