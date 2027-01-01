# MailOcean

**English** | [Polski](README.pl.md)

[![CI](https://github.com/OpenWave-AppWave/Mailocean/actions/workflows/ci.yml/badge.svg)](https://github.com/OpenWave-AppWave/Mailocean/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/github/license/OpenWave-AppWave/Mailocean)](LICENSE)

Open-source, self-hosted cold email outreach for small sales teams. Connect your own mailboxes, find leads, send personal multi-step sequences and work every reply from one shared inbox sorted by AI.

It is part of the Ocean suite of apps and uses the shared Ocean design system (Sea Glass).

One Docker image runs the web app and a background worker on PostgreSQL. The interface is in Polish and English, with light and dark themes.

## What it is

MailOcean is a tool in the style of Instantly or Lemlist for a team doing B2B outreach from its own domains. It sends a few plain-text messages per mailbox per day, which look like mail written by a person. It spreads the sending across many mailboxes and stops a sequence as soon as the contact answers. Replies count as results: they land in a shared inbox, AI sorts them, and leads move into a simple CRM.

It also sends newsletters and transactional mail of your own brands, through SMTP servers kept apart from the cold mailboxes. Cold mail and newsletters do not share people either: a consent to one is none to the other.

## Features

- **Mailboxes and domains**
  - SMTP/IMAP mailboxes with server auto-discovery and bulk import, plus Microsoft 365 through OAuth.
  - Warm-up between your own mailboxes.
  - Daily limits that ramp up gradually.
  - Mailbox health checks.
  - DNS checks (SPF, DKIM, DMARC), DMARC report parsing and blocklist checks (Spamhaus DQS).
- **Lead finder**
  - Apollo people search: searching is free, revealing contacts costs credits.
  - Google Maps business searches through Apify, with search areas drawn on a map.
- **Contacts**
  - CSV import and export, lists, custom fields and filters kept in the URL.
  - Address verification: DNS checks, plus MillionVerifier.
  - A global blocklist.
- **Campaigns**
  - A guided builder: Audience → Sequence → Schedule → Review and launch.
  - Multi-step sequences with A/B variants, variables, conditions and spintax.
  - A live preview for a real contact and reusable sequence templates.
  - Sending windows in each recipient's time zone.
  - Duplicating a campaign.
- **AI writing** (OpenAI)
  - Sequence drafts written from your product description and an "Improve this step" action.
  - A personal first line for each contact, written from public sources: website, LinkedIn, Google Maps.
  - Images and memes in follow-ups, chosen by their description.
  - A value message with a file, offered after a "no".
- **Replies**
  - A shared inbox fetched over IMAP.
  - Answers that landed in the spam folder stop the sequence too, and wait marked until somebody confirms them.
  - AI sorts replies into categories: interested, meeting, question, not now, not interested, unsubscribe, wrong person, other.
  - An out-of-office return date postpones the next step.
  - Keyboard shortcuts and answering from the app.
- **Deliverability guards**
  - Sending pauses automatically when the bounce rate climbs.
  - The recipient's address is verified before the first step is sent.
  - Every message has an unsubscribe link, and unsubscribes are honoured everywhere. A plain "please remove me" in an answer counts too, without AI.
- **Email marketing**
  - Brands with their logo, colours, footer and SMTP senders, kept apart from cold mailboxes.
  - Nine ready templates in the brand's look, an editor that works like a document, a preview for computer and phone, and a test to your own address.
  - AI fills a template with words about your topic and product. Layout, pictures and links stay, and nothing is saved before you look at it.
  - Subscribers with the proof of their consent: a sign-up form confirmed by mail, a file, or your site through the API.
  - Newsletters to one or more lists, now or at a chosen time, with a pause, a stop, and results: clicks per link, unsubscribes, bounces and spam reports. Opened messages are not counted.
  - Segments (list, day of joining, clicks, a contact field), and a test of two subjects: the better one goes to the rest.
  - Series: up to ten messages with times between them, after a sign-up or an event your site reports.
  - Transactional mail for your own sites through the API: templates with values, sent within seconds, with a log.
- **CRM**: a board of lead stages, with tasks and notes.
- **Statistics**: a dashboard with sends, replies, positive replies, bounces and the funnel. Results are also shown per campaign, step and variant, with CSV export.
- **API**: other tools read contacts, leads, campaigns, results and replies with a key, and can add contacts and work on leads. Keys have permissions and an expiry date; without a separate permission a key gets no personal data.
- **AI assistants (MCP)**: Claude and others can read the same things, with tokens in place of personal data. Changes they can only propose: a member approves each one under **To approve**.
- **Team**
  - No public sign-up: members join through invite links.
  - Password reset by email.
  - Account history, which cannot be edited.

## How it works

```mermaid
flowchart LR
  B[Browser] --> W[web: Next.js]
  W --> DB[(PostgreSQL)]
  K[worker: pg-boss schedules] --> DB
  K --> M[Your mailboxes: SMTP / IMAP / Microsoft 365]
  W --> API[OpenAI, Apify, Apollo, MillionVerifier]
  K --> API
```

The **web** container serves the app and applies database migrations before it starts. The **worker** runs the schedules:
- every minute it sends due steps and prepares personal lines;
- every few minutes it fetches replies, runs warm-up and collects Maps results;
- several times a day it checks mailbox health;
- every day it checks DNS and removes scraped source data older than 30 days.

Only the worker sends campaign mail.

## Requirements

- **Quick start:** Docker with Compose v2.
- **Development on the host:** Node.js 26 and pnpm 12. Node 26 no longer bundles corepack, so install it first: `npm install -g corepack && corepack enable`.
- **Sending real mail:**
  - your own mailboxes with SMTP and IMAP access, or Microsoft 365;
  - on domains with SPF, DKIM and DMARC set up;
  - ideally separate domains for outreach, so your main domain's reputation stays safe.

## Quick start with Docker

```sh
git clone https://github.com/OpenWave-AppWave/Mailocean.git
cd Mailocean
cp .env.example .env
```

Generate the required values and paste them into `.env`:

```sh
echo "POSTGRES_PASSWORD=$(openssl rand -hex 24)"
echo "BETTER_AUTH_SECRET=$(openssl rand -base64 32)"
echo "ENCRYPTION_KEYS=k1:$(openssl rand -base64 32)"
```

In `DATABASE_URL`, replace `<POSTGRES_PASSWORD>` with the same password. Leave `BETTER_AUTH_URL=http://localhost:3000` and uncomment `COMPOSE_FILE=compose.yaml:compose.dev.yaml`: on your own machine, that file adds the database and the local test services. Then start the stack and create the first member. The password is prompted twice and is never passed as an argument.

```sh
docker compose up --build -d --wait
docker compose exec web node cli.mjs create-member --email you@example.org --name "Your Name"
```

Open http://localhost:3000. The app reports its status at `/api/health`. Locally, `compose.dev.yaml` adds:
- PostgreSQL on `127.0.0.1:5433`;
- GreenMail, a test mail server used by the end-to-end tests;
- port mappings on loopback only.

## First steps in the app

1. **Integrations**, grouped by purpose:
   - **AI:** an OpenAI key, which the AI features need;
   - optionally **Lead finder** (Apollo, Apify) and **Deliverability** (MillionVerifier, Spamhaus DQS);
   - **System mail:** the SMTP server for invites and password resets. Every password reset link goes through it, so
     saving it asks for your MailOcean password, and the team gets a mail about each change through the previous server.
     When the person who saved or confirmed it loses access or changes their password, system mail stops until an active
     member confirms the server in Integrations. If nobody can sign in, create a member with `create-member`, sign in as
     that member, and confirm or replace the server.

   Every key is checked with its provider before it is saved, and stored encrypted.
2. **Microsoft 365 mailboxes (optional):**
   - register an app in Microsoft Entra ID with the redirect URI `<BETTER_AUTH_URL>/api/microsoft/callback`;
   - save its ID and secret in Integrations → Microsoft 365;
   - add the mailboxes with "Connect with Microsoft".
3. **Mailboxes:** add them one by one or import many at once, then start warm-up.
4. **Domains:** check the DNS records MailOcean suggests.
5. **Contacts:** import a CSV file or use the Lead finder.
6. **Campaigns:** choose the audience and the sending mailboxes, write or generate the sequence, set the schedule and launch.

## Development on the host

```sh
pnpm install
docker compose up -d db     # Postgres only
pnpm db:migrate             # apply migrations
pnpm dev                    # web app on http://localhost:3000
pnpm dev:worker             # worker, in a second terminal
pnpm cli create-member --email you@example.org --name "Your Name"
```

The project conventions for people and AI agents are in [AGENTS.md](AGENTS.md), and the design system is in [DESIGN.md](DESIGN.md).

## Tests

```sh
pnpm lint && pnpm typecheck
pnpm test                   # unit tests (Vitest)
pnpm test:db                # data-layer tests, need the compose database
pnpm exec playwright install chromium
pnpm test:smoke             # smoke tests against a running app (BASE_URL, default http://localhost:3000)
pnpm test:e2e               # full end-to-end suite, needs the local Docker stack
```

Stop the worker before the end-to-end tests (`docker compose stop worker`). If real API keys are configured, the worker could otherwise run paid lookups on test data.

## Deployment

`compose.yaml` on its own is the production stack: web and worker from one image, with PostgreSQL outside it, for example a managed database. Never set `COMPOSE_FILE` on a server. Both services have health checks:
- web calls `/api/health`;
- the worker's heartbeat must be younger than 90 seconds (it is refreshed by every job and by a database ping every 30 seconds).

Put a reverse proxy with TLS in front of the web service. The reference deployment uses Coolify with the Docker Compose build pack and a Coolify-managed PostgreSQL.

1. Set `DATABASE_URL`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL` (the public HTTPS address) and `ENCRYPTION_KEYS`. Treat them as runtime secrets, not build arguments.
2. Deploy. Migrations run automatically when the web container starts.
3. Create the first member from the web container's terminal with `node cli.mjs create-member …`.
4. Back up the database and keep `ENCRYPTION_KEYS` safe. Without them, stored mailbox passwords, DKIM keys and API keys cannot be decrypted.

## Environment variables

| Name | Meaning |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string for web and worker |
| `POSTGRES_PASSWORD` | Local compose only: password of the bundled PostgreSQL (hex, embedded in `DATABASE_URL`) |
| `BETTER_AUTH_SECRET` | Session signing secret, at least 32 random characters |
| `BETTER_AUTH_URL` | Public URL of the app; invite links, unsubscribe links, the Microsoft redirect and secure cookies derive from it |
| `ENCRYPTION_KEYS` | Keys for stored secrets and unsubscribe-link signatures: `id:base64(32 bytes)`, comma-separated. The first key encrypts. To rotate, put a new key first and keep the old ones |
| `OPENAI_API_KEY`, `OPENAI_MODEL`, `APIFY_TOKEN`, `APOLLO_API_KEY`, `SPAMHAUS_DQS_KEY` | Optional, read once: the worker's first start moves them into the panel. After that, keys and the AI model are managed only in Integrations, and these variables are ignored |
| `INSECURE_MAIL_TEST_HOSTS` | Local tests only: lets the named host (GreenMail) skip address, port and certificate checks. Never set it in production |

The Microsoft app credentials and the MillionVerifier key are entered only in the panel.

## API keys

Create a key in **Integrations → API and MCP**; it is shown once. Every request carries it:

```sh
curl -H "Authorization: Bearer ocn_mailocean_…" "https://mail.example.com/api/v1/leads?stage=meeting"
```

- `GET /api/v1/openapi.json` describes every route (no key needed).
- Amounts are whole numbers in the currency's smallest unit (`valueMinor`), dates are ISO in UTC, lists continue with `nextCursor`.
- To follow changes, ask `GET /contacts` or `GET /leads` with `updatedSince` set to a minute before your previous round began, and skip an `id` and `updatedAt` you already have.
- `POST` needs an `Idempotency-Key` header: the same request sent again applies once. `PATCH /leads/{id}` needs the `version` you read; `409` means the lead changed meanwhile.
- `POST /contacts` adds a contact or fills the empty fields of the one with that address. It joins no list and no campaign: a member decides who gets mail.
- A key can make 120 requests a minute. Deactivating a member, resetting their password by email or giving them a temporary one revokes their keys.
- The API cannot send cold mail, fill lists, start or change campaigns, lift blocks, delete data or start paid lookups.

### Transactional mail from your site

Order confirmations, notifications and similar mail go out as a brand's templates:

1. In **Marketing → Brands** add the brand with a sender for transactional mail, and list the domains its links may lead to.
2. In **Marketing → Templates** open a transactional template. Its key and the values it takes are at the top. A link in it to a place outside the brand's domains takes your password.
3. In **Integrations → API and MCP** create a key **for sending transactional mail**. It belongs to one brand and opens nothing else.

```sh
curl https://mail.example.com/api/v1/mail \
  -H "Authorization: Bearer $MAIL_KEY" -H "Idempotency-Key: order-A-17" -H "Content-Type: application/json" \
  -d '{ "template": "order-confirmation", "to": { "email": "anna@example.com", "name": "Anna" },
        "values": { "orderNumber": "A-17", "orderUrl": "https://shop.example.com/o/17", "items": "Winter jacket", "total": "€59.00" } }'
```

- Call it from your server, never from the browser: anybody can read a key there.
- One person per request, values only: no HTML, subject or sender. Links go in values of type link and lead to the brand's domains.
- The answer is an `id`. `GET /api/v1/mail/{id}` with the same key says `queued`, `sending`, `sent` or `failed` and why.
- An `Idempotency-Key` such as the order number makes a repeated request safe: the message goes out once.
- Limits: 120 messages a minute and 5,000 a day per key, 20 an hour to one person, and the daily limit of the brand's sender. Asking for a status: 60 times a minute.
- When the brand's server does not answer, MailOcean tries again for a day. The text of a message is stored encrypted and deleted once it is sent.
- `POST /api/v1/subscribers` signs somebody up to a list of the brand: `{ "list": "<id from the list's page>", "email": "anna@example.com", "firstName": "Anna", "consent": { "at": "2026-12-23T10:00:00.000Z", "text": "I want the newsletter", "source": "checkout" } }`. With `consent` at once (`active`); without it, or for somebody who once unsubscribed, after they press a button in a mail (`pending`).
- `POST /api/v1/events` reports what somebody did on your site: `{ "name": "order-placed", "email": "anna@example.com" }`. A series that waits for this event starts, once per person, when they get the brand's newsletters. The answer is always `accepted`, so a key does not show who is a subscriber.
- `bounce: "hard"` in the status means that there is no such address: the brand's next request to it gets `address_refused`, for 30 days or until a member allows it in **Marketing → Sending log**. Later bounces and spam reports are known only when the sender has a mailbox for returns (on the brand's page).
- A sender stops by itself when too many messages bounce or are marked as spam (newsletters: over 5% of any 100 to 500 messages; transactional: over 10% of any 100 to 200; spam reports only tell the member who set the sender). Requests then get `sender_not_ready` until a member resumes it.
- It also goes to people who unsubscribed from newsletters or cold mail, so use it only for what the person caused or needs to know.
- A web address or a bare `name.com` in a value of type text does not become a link: the first is refused, the second gets a space after its dots.
- A revoked key stops at once, with the messages it still has in the queue. When it has leaked, choose to end the newsletters of those it signed up as well. It is also revoked with the account of the member who made it: replace the keys of somebody before you deactivate them. An `Idempotency-Key` counts per key, so a request repeated with another key sends again.

## Sending a newsletter

1. Under **Newsletters**, create a draft from a template of the brand, choose the lists and write.
2. **Sending** shows what is still missing. SPF, DKIM and DMARC of the sender's domain have to be correct, and the brand needs a company name and address for the footer.
3. Check the number of people and confirm with your own password. When the number changes before you confirm, you are asked again.

- Everyone gets a newsletter once at most, also on several lists and after a restart. A message handed to the server without an answer counts as sent.
- A person who unsubscribes, or is blocked or deleted, after the start gets nothing more: each message is checked right before it leaves.
- Addresses from a file, a member or a site that the brand never wrote to get it in portions of 300 every half an hour, each only after the returned mail of the one before was read, so that a list full of dead addresses stops the sender early. That is why the sender needs a mailbox for returned mail. People who confirmed their sign-up do not wait.
- Links lead through `/c/…` on MailOcean's address, which counts a click without cookies and without keeping an IP address. Clicks that look like a mail scanner are left out.
- Somebody known only as a subscriber is left out of cold campaigns. A member can allow one person at a time on the contact's page; the team's own import, Lead finder and a connected ADTsunami do so as well.
- **Stop all sending** on a brand's page holds everything that brand sends, transactional mail included.

## Series

A series sends its messages by itself, each a set time after the one before. It starts with somebody's own sign-up to a list (a confirmed form, or the API) or with an event from your site. People a member adds by hand or from a file do not get it.

- Turning it on takes your own password. Whoever signed up before gets nothing.
- Everyone goes through a series once, also when they leave and sign up again. An unsubscribe or a block ends it at once.
- At least an hour passes between two messages.
- Pause it to change content or times, or to add a message at the end. Nobody new starts while it is paused; people under way go on when it is on again.
- The checks before each message, the limits and the returns mailbox are the same as for newsletters.

## What an unsubscribe stops

One click on an unsubscribe link, in any message, stops newsletters and series of all brands and all cold mail to that person. Messages about their own orders and accounts (transactional mail) still arrive. Nobody can bring them back: not a member, an import or the API. Only their own sign-up through a form does, once they confirm it from the mail, and then for newsletters only.

A sign-up form keeps an unconfirmed address for 48 hours. The consent (its words, date and source) stays with the subscriber and can be downloaded as CSV. Show the words of the consent to a lawyer before you use the form.

## AI assistants (MCP)

`POST /api/mcp` lets an assistant such as Claude read contacts, leads, campaigns, results and replies. Give your assistant the address `https://<your address>/api/mcp`. Claude, Claude Code and ChatGPT open MailOcean, where you sign in and allow the connection. In Claude Code:

```sh
claude mcp add --transport http mailocean https://mail.example.com/api/mcp
```

Then run `/mcp` in Claude Code and choose to sign in. Your address must be public and use https.

- You are asked every time an assistant connects. Proposing changes is off until you tick it.
- **Integrations → Connected assistants** lists them all; any member can disconnect any of them, at once. Resetting a member's password or deactivating them disconnects theirs.
- Other assistants use a key: make one **for an AI assistant** in **Integrations → API and MCP**. Such a key opens only this server, and an API key does not open it.
- Names, emails, phones, addresses, websites, own fields and the names of members and mailboxes reach the assistant as tokens like `[OSOBA_7F3K2Q]`. A member turns them back under **Decode tokens**. Deleting a contact deletes its tokens.
- A name of someone the app does not know, written into a note, a subject or a reply, may get through.
- With the permission **Propose changes** an assistant can ask for a note, a task or a change of a lead. Nothing happens until a member approves it under **To approve**; a proposal nobody decides ends after 14 days.
- Never give an API key to an assistant: with it, the assistant can see real data.

## Connecting Ocean apps

MailOcean works on its own and can be connected with ADTsunami and Hydrophone under **Integrations → Ocean apps**. Make a code in one app for the address of the other, and paste it there together with this app's address; the code works once, for 15 minutes, and only for that address. Both apps need a public HTTPS address and call each other at `/api/v1/connections/*`; every request is signed with a secret of that connection. Either side can disconnect at any time.

With Hydrophone connected, a lead has the button **Send to Hydrophone**; the CRM board sends up to 25 leads under one confirmation. A window shows exactly what leaves (the person, the deal and the reply) and where it lands. Nothing goes there by itself. A failed delivery is tried again for about 3 days, then waits for **Try again**. From then on Hydrophone decides the stage and value of that lead: won and lost come back by themselves with the amount, open stages follow the table on the connection's card. Cold mail to the person stops, and stays off while the deal is open or won.

With ADTsunami connected, a switch on its card lets its team add the person of an ad lead to a campaign here, after confirming that the person may be written to. It is off until you turn it on; blocked people, invalid addresses and people sales already talks to are refused.

When a contact is deleted here, connected apps that know it are told by ids alone. A person deleted in Hydrophone or ADTsunami stays here until a member decides under **To approve**: delete here too, or keep.

## Security

- **Stored secrets** (mailbox passwords, OAuth tokens, DKIM keys, API keys) are encrypted with AES-256-GCM under `ENCRYPTION_KEYS`, and read queries never return them.
- **Connections to user-supplied mail servers** go only to vetted public addresses.
- **Sign-in:**
  - sign-in and password forms are rate-limited;
  - there is no public sign-up;
  - new passwords are checked against known breaches.
- **Pages** are served with a strict Content Security Policy.

## Responsible use

Cold email is regulated. In the EU, GDPR covers processing contact data. Many countries also require prior consent for commercial messages by email, sometimes even to businesses: in Poland, for example, Article 398 of the Electronic Communications Law. You are responsible for complying with the law where you and your recipients are.

MailOcean supports this:
- every message carries an unsubscribe link;
- unsubscribes go to a global blocklist;
- a sequence stops when the contact replies.

## Project status

MailOcean is under active development by the OpenWave-AppWave team. Versions follow Semantic Versioning; before 1.0.0 a
minor version may change behaviour. Releases are listed on the [Releases](https://github.com/OpenWave-AppWave/Mailocean/releases) page and, from the first
release on, in `CHANGELOG.md`.

Releases are made by [release-please](https://github.com/googleapis/release-please) from the Conventional
Commit titles of merged pull requests. A release pull request collects the changes since the last version; merging it
tags the new version and writes `CHANGELOG.md`.

## Contributing

MailOcean is open source, not open contribution: you may use, modify and fork it under the MIT license, but it is
developed by the OpenWave-AppWave team only, and pull requests from outside the team are closed without review. Report
bugs and suggest features with the [issue forms](https://github.com/OpenWave-AppWave/Mailocean/issues/new/choose), and ask questions in
[Discussions](https://github.com/OpenWave-AppWave/Mailocean/discussions). Details: [CONTRIBUTING.md](CONTRIBUTING.md).

## Reporting a vulnerability

Report vulnerabilities privately through [private vulnerability reporting](https://github.com/OpenWave-AppWave/Mailocean/security/advisories/new), never in a
public issue or discussion. We confirm receipt within 5 working days. Details: [SECURITY.md](.github/SECURITY.md).

## License

[MIT](LICENSE)
