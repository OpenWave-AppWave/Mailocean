# AQUA decision record

Generated from `.aqua/state.json`; the state file is the source of truth.

## Goal and problem

**Goal.** Internal cold-email outreach tool in the style of Instantly: connect SMTP/IMAP mailboxes (including Google), run campaigns with multi-step sequences and follow-ups tied to offered products/services, auto-send with per-mailbox pacing, fetch replies and classify them with AI to build a lead base, with campaign statistics.

**Problem.** Outreach emails are sent by hand today; sending, follow-ups and reply triage should be automated.

**Users.** Internal team, a few people.

**Constraints.**
- No hard deadline or budget constraint stated
- Every message carries an unsubscribe link; global suppression list (GDPR/RODO, deliverability)
- No open-tracking pixel; stats from sends, replies, classifications, bounces, unsubscribes
- No mailbox warmup in the first version

## Stack

Next.js covers UI and API in one TypeScript app; sending, IMAP polling and AI run in a separate long-lived worker. pg-boss keeps the queue in Postgres (single datastore, jobs enqueued in the same transaction as the message row, per-key throttling) instead of adding Redis; per-mailbox pacing is app logic either way. Google mailboxes use app passwords over SMTP/IMAP so all mailboxes share one code path and no restricted Gmail API scopes (verification + CASA) are needed. AI SDK gives structured classification output and a one-line provider switch.

- Language: TypeScript
- Framework: Next.js (App Router) + separate Node worker process
- Runtime: Node 24 LTS, pnpm 12, single Next.js 16.5 app with a worker entrypoint (src/worker) bundled by esbuild
- Database: PostgreSQL 18 + Drizzle ORM 0.45 (node-postgres driver)
- pg-boss 12 (job queue in Postgres)
- nodemailer 10 (SMTP), added with the sending feature
- imapflow 2 + mailparser 3 (IMAP replies), added with the reply feature
- ai 7 + @ai-sdk/openai 4 + zod 4 (structured output), added with the AI features
- better-auth 1.7 (email + password), added with the auth feature
- Tailwind CSS 4 + shadcn/ui
- Vitest 5 (unit) + Playwright 1.65 (smoke/e2e)
- Mailbox passwords encrypted at rest (AES-256-GCM, key from env)

## Deployment

- Target: Coolify on a separate server (51.38.113.169)
- containers: One image for web and worker. Locally compose.override.yaml adds Postgres; in production compose.yaml runs web + worker only
- build: Coolify builds from the git repo (dockercompose build pack, /compose.yaml); lint, typecheck and tests run locally before push; auto-deploy off
- database: Coolify-managed Postgres 18 (standalone resource, internal network only); daily pg_dump at 03:00 kept 14 days on the same server
- domain: mailocean.appwave.dev
- dns: GoDaddy, A record mailocean.appwave.dev -> 51.38.113.169, set manually by the user
- tls: Coolify proxy with Let's Encrypt
- localPorts: Host ports 5432 and 6379 are taken by grantaiv2 on the dev box; local Compose must use other host ports
- Secret names (values never stored here): POSTGRES_PASSWORD, DATABASE_URL, OPENAI_API_KEY, COOLIFY_URL, COOLIFY_API_TOKEN

## Toolkit

- @axe-core/playwright: WCAG 2.1 AA checks in e2e (installed)
- papaparse: CSV parsing client + server (with contacts import feature)
- pino: JSON logs with redaction, read in Coolify (with first feature that logs mail or credential data)
- zod, drizzle-kit, better-auth, nodemailer, imapflow, mailparser, ai, @ai-sdk/openai, shadcn/ui, @tanstack/react-table, recharts:  (with the feature that needs each)
- Built on the standard library: Template variables: own renderer for {{field}}, {{field|default}}, {spin|tax}, with tests
- Built on the standard library: SMTP/IMAP autodiscovery: node:dns MX/SRV + Thunderbird autoconfig
- Built on the standard library: Mailbox password encryption: node:crypto AES-256-GCM
- Built on the standard library: List-Unsubscribe / List-Unsubscribe-Post headers (RFC 8058)
- Skill accessibility-review (anthropics/knowledge-work-plugins@ac1fedc (Apache-2.0), project .claude/skills)
- Skill security stack (differential-review, semgrep, sharp-edges, security-and-hardening, security-requirement-extraction, owasp-top-10-testing, penetration-testing-with-strix, audit-prep-assistant) (user, already installed)
- Skill design stack (impeccable, ui-ux-pro-max, frontend-design, web-design-guidelines) (user, already installed)
- MCP next-devtools: `next-devtools-mcp@0.4.2`
- MCP playwright: `@playwright/mcp@0.0.87 --headless --browser chromium`
- MCP shadcn: `shadcn@4.24.1 mcp`
- Security: every large feature: differential-review + semgrep + /security-review + pnpm audit; before the first release: Strix OWASP run against local stack only
- Dependency policy: Dependabot weekly grouped PRs (npm, actions, docker), 1-day cooldown; minimum release age 24h (pnpm-workspace.yaml); licences MIT, Apache-2.0, BSD, ISC only

## Agents

- **researcher** (sonnet): Research approach, packages, pitfalls and sources before a large feature; read-only
- **architect** (opus): Spec to smallest plan that fits the codebase, [P] marks for parallel tasks; read-only
- **implementer** (opus): One task from tasks.md with tests; may install packages the plan names after pnpm audit; never commits
- **security-reviewer** (opus): Security gate on the diff, pass/blocked verdict (high/critical block)
- **test-runner** (sonnet): Lint, typecheck, unit, smoke, e2e and failure diagnosis; no code changes
- **designer** (opus): Build and review every UI change against DESIGN.md, a11y review, browser check

## Workflow

- largeFeature: branch feature/<id> -> PR -> human review -> merge to main
- smallChange: directly on main
- securityVerdict: blocking for high and critical findings
- parallelTasks: independent [P] tasks of one feature may run as parallel implementers in separate git worktrees
- designReview: every UI change

## Tracker

- none

## Feature history

| Feature | Spec | PR | Tests | Security | Date |
|---|---|---|---|---|---|
| Team login (invites, temporary passwords, deactivation, PL/EN, app shell) | [specs/001-team-auth](../specs/001-team-auth) | https://github.com/OpenWave-AppWave/Mailocean/pull/5 | unit 23/23, db 10/10, smoke 2/2 local and production, e2e 27/27 (full suite) | 1 high, 2 medium, 7 low found; all fixed except 2 low accepted with reasons (specs/001-team-auth/notes.md); recheck pass | 2026-12-11 |
| Mailboxes and sending domains (SMTP/IMAP, DNS discovery, encrypted credentials, DKIM, DNS/blocklist checks, health checks) | [specs/002-mailboxes](../specs/002-mailboxes) | https://github.com/OpenWave-AppWave/Mailocean/pull/6 | unit 79/79, db 17/17, smoke 2/2 local and production, e2e 30/30 (full suite, GreenMail) | 1 high, 1 medium, 3 low, 4 info found; all fixed; recheck found SMTP socket leak, fixed and verified; Semgrep 0 | 2026-12-11 |
| Contacts, lists, blocklist, CSV import and export | [specs/003-contacts](../specs/003-contacts) | https://github.com/OpenWave-AppWave/Mailocean/pull/7 | unit 117/117, db 25/25, smoke 2/2 local and production, e2e contacts + mailboxes + smoke 9/9, a11y 4/4 (full suite deferred, 1 of 3) | 0 critical/high, 2 medium, 4 low; all fixed except 1 low accepted (export/search cost at scale); recheck pass; Semgrep 0 | 2026-12-11 |
| Campaigns, sequences with A/B variants, products, preview and AI drafts | [specs/004-campaigns](../specs/004-campaigns) | https://github.com/OpenWave-AppWave/Mailocean/pull/8 | unit 130/130, db 29/29, smoke 2/2 local and production, e2e campaigns + contacts + smoke + live AI draft 7/7, a11y 4/4 (full suite deferred, 2 of 3) | 0 critical/high, 1 medium, 2 low, 4 info; fixed (plus ReDoS and subject sanitising); recheck pass; Semgrep 0 | 2026-12-11 |
| Sending (launch/pause, limits, threads, unsubscribe, DKIM, history) | [specs/005-sending](../specs/005-sending) | https://github.com/OpenWave-AppWave/Mailocean/pull/9 (merged, deployed) | unit 141, db 38, e2e 35/35 full suite on a clean DB | 0 critical/high, 3 medium, 6 low; all fixed; rechecks pass; Semgrep 0 (e2e TLS exception) | 2026-12-11 |
| Replies, AI classification and leads | [specs/006-replies-ai](../specs/006-replies-ai) | https://github.com/OpenWave-AppWave/Mailocean/pull/10 (merged, deployed) | unit 163, db 43, e2e replies + sending + smoke + a11y | 0 critical/high, 2 + 3 medium (incl. rechecks), lows; all fixed; Semgrep e2e TLS exception only | 2026-12-11 |
| Statistics dashboard and A/B results | [specs/007-statistics](../specs/007-statistics) | https://github.com/OpenWave-AppWave/Mailocean/pull/11 (merged, deployed) | unit 163, db 45, e2e replies + sending | 0 critical/high/medium, 3 low (2 fixed, 1 accepted) | 2026-12-11 |
| UI polish, micro-animations and the MailOcean logo | DESIGN.md | https://github.com/OpenWave-AppWave/Mailocean/pull/12 (merged, deployed) | unit 163, e2e 36/36 full suite incl. a11y 4/4 | UI only | 2026-12-11 |
| Replying from MailOcean (in-thread answers, AI drafts) | [specs/008-reply-composer](../specs/008-reply-composer) | https://github.com/OpenWave-AppWave/Mailocean/pull/13 (open) | unit 170, db 47, e2e replies round trip, a11y 4/4 | 0 critical/high/medium; 6 low fixed | 2026-12-12 |
| Mailbox warm-up | [specs/009-warmup](../specs/009-warmup) | https://github.com/OpenWave-AppWave/Mailocean/pull/14 (open, stacked on #13) | db 52, e2e warm-up (two GreenMail accounts) | 0 critical/high; 3 medium fixed | 2026-12-12 |
| CRM: pipeline, owners, value, tasks, notes, activity | [specs/010-crm](../specs/010-crm) | https://github.com/OpenWave-AppWave/Mailocean/pull/15 (open, stacked on #14) | db 58, full e2e 38/38 on a clean DB | 0 critical/high; 3 medium fixed | 2026-12-12 |

## Decisions

| Stage | Question | Answer | Date |
|---|---|---|---|
| discover | AQUA skills install location | project-local .claude/skills | 2026-12-11 |
| discover | Project definition | Instantly-style internal cold-email tool; sequences and follow-ups are required | 2026-12-11 |
| discover | How Google mailboxes connect | App password over SMTP/IMAP; SMTP/IMAP servers discovered from DNS | 2026-12-11 |
| discover | Sequences / follow-ups in MVP | Yes, in MVP | 2026-12-11 |
| discover | Tracking in statistics | Sends, replies, classifications, bounces, unsubscribes; no open pixel, no click tracking | 2026-12-11 |
| discover | AI scope | Reply classification with editable prompt per campaign/product; per-contact content personalization; draft replies | 2026-12-11 |
| discover | AI provider | Vercel AI SDK with OpenAI | 2026-12-11 |
| discover | Job queue | pg-boss on Postgres (instead of BullMQ + Redis) | 2026-12-11 |
| discover | Who logs in | A few team members, email + password (Better Auth), shared data, no roles | 2026-12-11 |
| discover | Contact source | CSV import with column mapping + manual add, dedupe by email, custom fields | 2026-12-11 |
| deploy | Containerize with Docker | Yes | 2026-12-11 |
| deploy | Production target | Coolify on a separate server (51.38.113.169) | 2026-12-11 |
| deploy | Build and release | Coolify builds from git; lint/tests run locally | 2026-12-11 |
| deploy | Database and backups | Postgres container, pg_dump backups on the same server | 2026-12-11 |
| deploy | Environments | local + production | 2026-12-11 |
| deploy | Domain and DNS | mailocean.appwave.dev, DNS at GoDaddy pointing to 51.38.113.169 | 2026-12-11 |
| init | Package manager | pnpm | 2026-12-11 |
| init | Repo layout | Single Next.js app with a separate worker entrypoint, one image, two containers | 2026-12-11 |
| init | Spec Kit | Installed (specify CLI already present); initialised with the claude integration | 2026-12-11 |
| init | Ponytail | AGENTS.md copied from DietrichGebert/ponytail | 2026-12-11 |
| init | Remote | github.com/OpenWave-AppWave/Mailocean, public, open source (MIT) | 2026-12-11 |
| init | Secret scanning | gitleaks as a GitHub Actions job (no local install) | 2026-12-11 |
| toolkit | CSV parser | papaparse | 2026-12-11 |
| toolkit | Template variables | Own small renderer with tests (no liquidjs) | 2026-12-11 |
| toolkit | Email editor | Plain text with variable preview | 2026-12-11 |
| toolkit | Local mail test server | GreenMail (SMTP + IMAP) in compose.override | 2026-12-11 |
| toolkit | Logs and errors | pino JSON logs in Coolify, no external error tracker | 2026-12-11 |
| toolkit | Agent tools | next-devtools-mcp, Playwright MCP, shadcn MCP, @axe-core/playwright, accessibility-review skill; security-guidance plugin declined | 2026-12-11 |
| toolkit | Security depth | Semgrep CLI installed for the gate; Strix before the first production release | 2026-12-11 |
| toolkit | Dependency policy | Dependabot weekly grouped + pnpm minimumReleaseAge 24h + permissive licences only | 2026-12-11 |
| toolkit | Design direction | Glass effect based on the AppWave brand, light + dark | 2026-12-11 |
| toolkit | First deploy | Deployed empty app to Coolify; production DB is a Coolify-managed Postgres with daily backups | 2026-12-11 |
| agents | Which agents | researcher, architect, implementer, security-reviewer, test-runner, designer (no deliverability-reviewer) | 2026-12-11 |
| agents | Implementer autonomy | May install packages named in the plan after pnpm audit; never commits | 2026-12-11 |
| agents | Models | opus for architect, implementer, security-reviewer, designer; sonnet for researcher, test-runner | 2026-12-11 |
| agents | Change flow | Large features on branches with PR and human review; small changes on main; security verdict blocks on high/critical | 2026-12-11 |
| agents | Parallel implementers | Allowed for [P] tasks in separate worktrees | 2026-12-11 |
| agents | Designer review | Every UI change | 2026-12-11 |
| agents | Default theme | Follow system; dark is the reference theme | 2026-12-11 |
| agents | Backdrop glow | Mint + sky | 2026-12-11 |
| agents | Unsubscribe classification colour | Violet (coral reserved for errors) | 2026-12-11 |
| agents | AppWave logo in the app | None; MailOcean wordmark only | 2026-12-11 |
| feature:001-team-auth | Account creation | First member via CLI; then one-time invite links (48 h) created by any member | 2026-12-11 |
| feature:001-team-auth | Forgotten password | Teammate sets a (generated) temporary password; sessions end; forced change at next sign-in; event logged | 2026-12-11 |
| feature:001-team-auth | Deactivation | Any member except self; sessions end immediately; reactivation possible | 2026-12-11 |
| feature:001-team-auth | Two-factor authentication | None (owner's decision) | 2026-12-11 |
| feature:001-team-auth | Password policy | 12-128 characters + Have I Been Pwned range check | 2026-12-11 |
| feature:001-team-auth | Session length | 7 days, renewed with activity | 2026-12-11 |
| feature:001-team-auth | Interface language | Polish and English with a switcher (next-intl) | 2026-12-11 |
| feature:002-mailboxes | Microsoft 365 / Outlook.com | Refuse with an explanation (IMAP basic auth is gone, no OAuth yet) | 2026-12-11 |
| feature:002-mailboxes | Server discovery | DNS only (known MX providers, SRV); no ISPDB or autoconfig HTTP | 2026-12-11 |
| feature:002-mailboxes | Scope | One feature: mailboxes, limits, signature, health checks, sending domains with own DKIM key and DNS/blocklist checks | 2026-12-11 |
| feature:002-mailboxes | Mailbox ownership | Shared by the team, creator shown | 2026-12-11 |
| feature:003-contacts | Grouping | Named lists, many-to-many; campaigns will pick lists | 2026-12-11 |
| feature:003-contacts | Known address on import | Fill empty fields only, add to the list | 2026-12-11 |
| feature:003-contacts | Blocklist | Now, global addresses and domains, manual and from a file; unsubscribe (005) will feed it | 2026-12-11 |
| feature:003-contacts | Fields | Standard fields plus custom fields from extra CSV columns | 2026-12-11 |
| feature:003-contacts | Address verification | Syntax plus MX/A per domain; invalid stored and excluded from campaigns | 2026-12-11 |
| feature:003-contacts | Erasure | Hard delete with optional block; export, manual add/edit and bulk actions in scope; 50,000 rows per import | 2026-12-11 |
| feature:004-campaigns | Split with sending | 004 builds and validates (draft); launch and sending in 005 | 2026-12-11 |
| feature:004-campaigns | Products | Catalogue chosen per campaign | 2026-12-11 |
| feature:004-campaigns | Format and personalisation | Plain text with mailbox signature; variables with fallbacks, spintax, A/B variants | 2026-12-11 |
| feature:004-campaigns | Follow-ups and stopping | Same thread by default; reply stops the contact; optional stop for the whole company domain | 2026-12-11 |
| feature:004-campaigns | Schedule | Mailbox rotation (sticky per contact), sending window, daily new-contact limit, optional business-day delays | 2026-12-11 |
| feature:004-campaigns | AI | Draft generator; model gpt-6-luna (newest cheapest available), OPENAI_MODEL override | 2026-12-11 |
| feature:005-sending | Merge and deploy | PRs stay open for the owner's review (owner away); nothing deployed | 2026-12-11 |
| feature:006-replies-ai | Polling and stopping | Every 5 min, INBOX; replies stop, auto-replies don't; company stop skips free mail (owner away, recommended option) | 2026-12-11 |
| feature:006-replies-ai | Spoofed senders | Only replies in our own thread are verified; unverified ones never stop a company or block automatically | 2026-12-11 |
| feature:007-statistics | Scope | Dashboard on the home page (7/30/90 days, campaign filter), A/B results on the campaign page; no CSV, no open/click tracking (owner away, recommended option) | 2026-12-11 |
| finish:ui-polish | Polish and logo | Refinement of the Sea Glass system; new mark (envelope flap over the mint wave) | 2026-12-11 |
| feature:008-reply-composer | Recipient, footer, limits | Answer to the address that wrote; no unsubscribe footer; counts toward the daily limit, hard ceiling 2x (owner away) | 2026-12-11 |
| feature:009-warmup | Network and defaults | Own mailboxes only with an ownership probe; +2/day to 20, 30% replies, 07-20 Warsaw (owner away) | 2026-12-11 |
| feature:010-crm | Scope | Built-in pipeline with fixed stages, owner, PLN value, tasks, notes, activity; replaces the Leads list (owner away) | 2026-12-12 |
