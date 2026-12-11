# MailOcean

Open-source cold email outreach tool: connect SMTP/IMAP mailboxes, run campaigns with sequences and follow-ups, classify replies with AI and build a lead base. Work in progress.

## Stack

Next.js (App Router) and a separate Node worker, PostgreSQL with Drizzle ORM, pg-boss for jobs. One Docker image runs both the web app and the worker.

## Run with Docker

```sh
cp .env.example .env   # set POSTGRES_PASSWORD (hex), fill DATABASE_URL with it
docker compose up --build
```

The app listens on http://localhost:3000 and reports its status at `/api/health`. Locally, `compose.override.yaml` adds Postgres and the port mappings.

## Deploy

`compose.yaml` alone is the production stack (web + worker). It needs `DATABASE_URL` pointing at an existing Postgres. The reference deployment runs on Coolify with the Docker Compose build pack (`/compose.yaml`) and a Coolify-managed Postgres.

## Develop on the host

```sh
pnpm install
docker compose up -d db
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
