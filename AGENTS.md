# MailOcean

Internal, open-source cold-email outreach tool (Instantly-style) for a small sales team: SMTP/IMAP mailboxes, campaigns with sequences, AI reply classification, lead base, statistics. Live at https://mailocean.appwave.dev. Part of the Ocean suite: the UI follows the shared Ocean design system (Sea Glass), mirrored in `DESIGN.md`.

## Stack

TypeScript 6 on Node 26 (the image installs corepack from npm), pnpm 12 (pinned by hash in `packageManager`). Next.js 16.5 App Router (Cache Components **off**, standalone output) plus a separate worker (`src/worker`, pg-boss 12). PostgreSQL 18 via Drizzle ORM 0.45. better-auth 1.7.30 (core only), next-intl 4 (pl/en, no URL prefixes), Tailwind 4 + shadcn/ui (Radix), next-themes. Vitest 5, Playwright 1.66 + axe. One Docker image runs web and worker; production on Coolify.

## Commands

| Purpose | Command |
|---|---|
| Install | `pnpm install --frozen-lockfile` |
| Local stack (db, web, worker, GreenMail) | `docker compose up --build -d --wait` with `COMPOSE_FILE=compose.yaml:compose.dev.yaml` in `.env` (Postgres on host port 5433) |
| Dev on the host | `docker compose up -d db && pnpm db:migrate`, then `pnpm dev` and `pnpm dev:worker` |
| Build | `pnpm build && pnpm build:server` (worker, cli, migrate bundles in `dist/`) |
| Lint / types | `pnpm lint`, `pnpm typecheck` |
| Unit tests | `pnpm test` |
| Data-layer tests | `pnpm test:db` (needs the compose db) |
| Smoke / e2e | `pnpm test:smoke`, `pnpm test:e2e` (need the local stack; `BASE_URL` for another target) |
| New migration | edit `src/db/schema.ts`, then `pnpm db:generate`; custom SQL: `pnpm db:generate --custom --name <name>` |
| Create a member | `docker compose exec web node cli.mjs create-member --email <email> --name <name>` |

## Layout

- `src/app`: routes. `(app)/` is the signed-in area; `sign-in`, `invite/[token]`, `new-password`, `oauth/*` are public or semi-public. Server Actions live next to their page in `actions.ts`.
- `src/lib`: shared server code (lead finder: `apollo.ts`, `apollo-filters.ts`, `prospects.ts`, `maps-cost.ts`; personalization: `personalization.ts`, `enrichment.ts` (sources, Apify runs), `apify.ts`, `web-fetch.ts` (vetted page fetch), `ai-line.ts`; CRM: `crm.ts`; statistics: `stats.ts`; deliverability: `send-guard.ts` (bounce guard, ramp), `verification.ts` (MillionVerifier), `time-zones.ts`, `dmarc.ts`; answers: `member-reply.ts`; warm-up: `warmup.ts`, `warmup-content.ts`; replies: `replies.ts`, `reply-parse.ts`, `reply-ai.ts`, `openai.ts` (shared Responses call); sending: `sending.ts`, `compose-message.ts`, `unsubscribe-token.ts`, `time.ts`; campaigns: `campaigns.ts`, `template.ts`, `ai-draft.ts`; contacts: `contacts.ts` data layer, `contact-import.ts` pure CSV helpers, `email-check.ts`; `auth.ts`, `session.ts`, `team.ts`, `passwords.ts`, `tokens.ts`, `redirects.ts`, `locale.ts`; mailboxes: `mailboxes.ts` data layer, `secrets.ts`, `net-guard.ts`, `mail-discovery.ts`, `mail-connection.ts`, `domain-auth.ts`, `rate-limit.ts`). `src/worker`: pg-boss schedules (`send-tick`, `mailing-tick` and `personalize-tick` every minute, `reply-poll`, `returns-poll`, `warmup-tick` and `maps-collect` every 5 min, `mailbox-health` every 6 h, `domain-dns` and `enrichment-purge` daily). `src/db`: schema, generated better-auth schema, migrator. `drizzle/`: SQL migrations (never edit an applied one).
- `src/components`: app components; `src/components/ui`: shadcn components adapted to DESIGN.md.
- `src/lib/mailing`, `src/app/(app)/marketing`: email marketing (brands with their look and SMTP senders). A brand's sender and a cold mailbox never share a domain: both sides check it in their saving transaction (`saveSender`, `connectMailbox`). A message is a TipTap document: `cleanDoc` (`content.ts`) rebuilds it from known elements on every save, `renderMail` (`render.ts`) makes HTML and text once, and `fill` puts one person's values in, escaped for the place they stand in. A value that is a whole link has to be declared as one. The panel shows messages only in a frame with `sandbox="allow-same-origin"`. Library pictures placed in brand mail are public at `/i/<id>` (`public_at`); nothing else in the library is.
- `messages/{pl,en}.json`: every UI string; both files keep the same keys.
- Tests: `src/**/*.test.ts` (unit), `src/**/*.db.test.ts` (Postgres), `e2e/*.spec.ts` (Playwright, helpers in `e2e/fixtures.ts`). Tool configs sit next to what they serve: `src/test/vitest.config.mts`, `e2e/playwright.config.ts` (output in `e2e/results`), `drizzle/drizzle.config.ts`; the scripts pass them.

## Conventions

- Every Server Action and signed-in page starts with `requireMember()` from `src/lib/session.ts`; the proxy (`src/proxy.ts`) is only an optimistic cookie check.
- Validate action input with zod at the boundary. Actions return `{ ok: true, ... } | { ok: false, error: <code> }` (or a state with `error`); codes are translated via `errors.<code>` in the messages files.
- Member, invite and password changes go only through `src/lib/team.ts`: one transaction per change, session revocation and an `account_event` row inside it. `account_event` is append-only (DB trigger). A new password or a deactivation ends every session, open invite and pairing code of the member (also the session that asked: the action calls `signInAgain`); keys, mailboxes and connections they saved stay and are named in `integrations_to_check`.
- A temporary password works for 72 hours (`TEMPORARY_HOURS`) and ends when whoever set it loses access or changes their password. Setting one and reactivating a member take the actor's own password (`withOwnPassword` in the team actions).
- The system mail server is used only while an active member answers for it: `distrustMailServerOf` (`team.ts`) stops it when that member loses access or changes their password, `confirmSmtp` starts it again. Saving and confirming take the member's own password (`provePassword`). Notices of the sending guard wait meanwhile (`sendWaitingNotices`).
- An action that waits on the network before it saves a secret passes `SignedIn` (member and session) and asks `stillSignedIn` again inside the transaction that saves.
- Loops over campaigns, runs or connections in the worker go through `eachAlone` (`src/lib/each-alone.ts`): one that fails is logged by code and waits, the rest go on.
- What a password check allows is written under a lock on the member's row (`no key update`, never `update`: approving a proposal names its member) and only if the password and the session are still the ones that were checked (`confirmSignIn`, `stillTheirs` in `team.ts`, the same as in ADTsunami). Lock order everywhere: member, grants, their tokens, proposals; a contact before its proposals, several proposals by id.
- Every step in `team.ts` and `system-mail.ts` that ends or gives access, or changes the mail server, starts its transaction with `lockAccess`; making an invite or a reset link takes it shared.
- Sign-in goes through better-auth's HTTP endpoint (`authClient.signIn.email`): server-side `auth.api` calls skip the rate limiter. Other better-auth endpoints are disabled (`disabledPaths`, plus `signInGuard` for parametrised paths). Besides the IP limit, `signInGuard` (`src/lib/sign-in-guard.ts`) counts failed sign-ins per address (10 per visitor, 30 per IPv6 /48, 300 overall per 15 min); a browser that signed in before has a cookie (`src/lib/known-device.ts`) and 10 tries of its own, so strangers cannot lock its member out.
- A new rate-limit key that a stranger can choose (an address, an IP) goes into `PUBLIC_KINDS` (`src/lib/rate-limit.ts`), so that its flood cannot push out other counts. Text a stranger typed is the last part of a key, after a fixed scope.
- Password reset by email (feature 021) goes only through `team.ts` (`requestPasswordReset`, `resetPassword`); the public action does the lookup and the mail in `after()` so answers do not reveal members. System mail (reset links, invites) goes only through `sendSystemMail` (HTML part from `systemMailHtml`, escaped text only) (`src/lib/system-mail.ts`, SMTP set in Integrations), never through a cold-email mailbox. Public actions rate-limit by `clientIp` (rightmost X-Forwarded-For, IPv6 per /64).
- What lets somebody in or out, or lets data go somewhere, takes the member's own password through `withOwnPassword` (`src/lib/own-password.ts`, field `OwnPasswordField`): invites, temporary passwords, deactivating and reactivating, the system mail server, provider keys, API keys, connecting an app, another server or login of a saved mailbox, a brand's sender (its server, login, address or reply address), another domain for a brand's links or another site behind its logo, raising a sender's limits, a place a saved transactional template did not lead to before (`placesLedTo`), the mailbox for a brand's returns, a mailbox that was here before (not at Microsoft), a mailbox added to a campaign that sends. Its `allowed` is asked again in the transaction that saves. An AI assistant is allowed only from a session younger than 15 minutes. Other settings of the team ask `stillSignedIn`.
- Server Actions that wait on the network (AI, SMTP/IMAP, DNS, Apollo, import chunks) are listed in `LONG_ACTIONS` (`src/app/api/run/registry.ts`) and called from the browser with `runLong("<name>", …)`: Next.js runs Server Actions one at a time per tab, so a slow one would hold up every other click. `runLong` does not refresh the page (call `router.refresh()`), drops trailing `undefined` arguments (JSON) and resolves failures to `{ ok: false, error: "http_<status>" }` or `{ ok: false, error: "network" }`. Run it through `useLongTask` (`src/lib/use-long-task.ts`), never inside `useTransition`: React 19 entangles async transitions, so a pending one would block navigation. Warm-up starts are queued (`requestWarmup`) and proved by the worker (`warmup-start`); never probe inside a request.
- Every error code shown in the UI goes through `useErrorText(namespace?)` (`errorTextOf` on the server, `src/lib/error-text.ts`): namespace → `errors.<code>` → the generic message with the code, never a raw key.
- GET routes that return data or files use `memberForRead` (`src/lib/api-auth.ts`: Sec-Fetch-Site same-origin/none, 401 instead of a redirect); exports are rate-limited with `allow()`. Responses from external APIs are read through `readCapped`/`readJson` (`src/lib/read-capped.ts`) with a size cap per client.
- Mailbox and sending-domain changes write an `account_event` in the same transaction (`audit` in `mailboxes.ts`).
- New passwords always pass `validateNewPassword` (12–128 chars, breach check that fails open).
- What the team has one of (a provider key, the mail server) sits in `Replaceable` (`src/components/replaceable.tsx`, synced from the design system): saved, it shows no field, only "Change" and `RemoveDialog`, whose text says what stops working. The form is a component of its own, so closing it forgets what was typed.
- UI: tokens and glass utilities (`glass-panel`, `glass-dense`, `glass-float`) from `src/app/globals.css`, which mirrors DESIGN.md. Dense data sits on `glass-dense`. No hard-coded strings. Top-level pages use `PageHeader` and `EmptyState`; action feedback goes through toasts (`src/components/toast.tsx`, Undo where the change can be reversed); motion lives in `src/app/motion.css` and honours reduced motion.
- Links that leave the app (invites) are built from `BETTER_AUTH_URL`, never from the Host header.
- Stored secrets (mailbox passwords, DKIM private keys) go through `encryptSecret`/`decryptSecret` with an AAD naming row and field (`mailbox:<id>:password`); ids are app-generated so the AAD exists before insert. Read queries never select secret columns.
- Service API keys (OpenAI, Apify, Apollo, Spamhaus DQS) and the AI model live only in the panel: read keys through `secret(name)` and the model through `aiModel()` (`src/lib/app-secrets.ts`; tables `app_secret`, AAD `app_secret:<name>:value`, and `app_setting`). Never read `process.env` for them. The worker's `importFromEnv()` moves env values into the panel once per key (never again after any panel change). Saves verify with the provider (a model gets a test request with the app's options) and write an `account_event` (`api_key_saved`/`api_key_removed`/`ai_model_changed`, last four characters only). Web and worker cache for 30 s.
- Every outbound connection to a user-supplied host goes through `resolvePublicHost` + `assertMailPort` (`net-guard.ts`) and connects to the vetted IP with TLS servername = hostname. A stored password is only ever sent to the server it was saved for.
- Mailbox sign-in always comes from `credentialsOf(box)` (`src/lib/mailbox-credentials.ts`): the decrypted password, or for `provider = 'microsoft'` an OAuth access token (`mailboxAccessToken`, refresh token encrypted with AAD `mailbox:<id>:oauth`). Microsoft mailboxes use fixed servers (`MICROSOFT_SERVERS`) and are only added or renewed through "Connect with Microsoft" (`startMicrosoftSignInAction` → `/api/microsoft/callback` → `completeSignIn`); `oauth_expired` marks the mailbox `auth_failed`. MailOcean does not DKIM-sign for Microsoft domains.
- Expensive or outbound actions (connection tests, discovery, DNS checks) share `allow("mail-test:<member>", 10, 60 s)` from `rate-limit.ts`.
- Contacts: imports are parsed in the browser and sent in chunks (≤ 500 rows, ≈ 512 KB; Server Actions accept 3 MB since feature 020, for library uploads); the server re-validates every row. Free text passes `toStorable` (no NUL, well-formed UTF-16) before Postgres. Address checks go through `checkDomains` (`email-check.ts`), which shares ten DNS slots process-wide. "Blocked" is derived from `suppression` in queries, never stored on the contact.
- An address is stored and compared in one form, from `normaliseEmail` (`contact-import.ts`): small letters, the domain as in DNS (`xn--…`). Senders of incoming mail come from `senderOf` in the same form.
- People erased on request stay away through a keyed hash (`erased-address.ts`): `blockedAddresses`, `createContact` and `updateContact` ask it, and only a member brings somebody back (`returning`). An unsubscribe link outlives its contact.
- List filters live in the URL and apply without a button through `LiveFilterForm` (`src/components/live-filter-form.tsx`): wrap the page in `group/live` and dim results with `group-has-[[data-pending]]/live:opacity-60`. Contact filters are parsed only by `parseContactFilter` (`src/lib/contact-filter.ts`, allow-lists and `toStorable`) and applied by `filterWhere`; bulk actions on "all matching" re-run the filter on the server and refuse when the count differs from what the member confirmed.
- Memes and files (feature 020): uploads go through `inspectFile` (`media-file.ts`): the type comes from the bytes, image metadata is stripped, SVG is refused; files live in `media_asset` and are served by `/api/media/[id]` (members, sandbox CSP) and, for pictures of brand mail only, `/i/[id]`. A meme goes inline (CID) through `mailBody` (`compose-message.ts`), never in step 1. Value messages after a "no" are `value_draft` rows sent only by a member through `sendMemberReply` with `value` (draft id = message id, unsubscribe footer included).
- A campaign that has sent is never deleted (`deleteCampaign` refuses): its records recognise later answers.
- Campaign templates go through `src/lib/template.ts` only (text substitution, no evaluation; conditions `{{#if}}…{{else}}…{{/if}}` resolve first, then variables, then spintax); rendered subjects through `toSubjectLine`. Step and variant ids are stable across saves (`saveSequence` diffs by id): sends and statistics will refer to them.
- Lead stages change only through `setLeadStage` (members) or `advanceLead` (automatic, conditional); both write `lead_event`. Task due days are Warsaw calendar days (`todayIn`, `validDueDay`).
- A domain function that changes contacts, leads or blocks takes an optional last argument `on: Executor` (`src/lib/db.ts`), so it can join its caller's transaction. A reply's category, lead and block are saved in one transaction (`applyCategory`); DNS, AI and other network calls stay outside transactions.
- `src/lib/ocean/` is shared by the three Ocean apps and written in ADTsunami: copy it 1:1 with its tests and fixtures, never edit it here. App code stays out of it (everything is injected).
- `src/lib/connect/` is what MailOcean adds to it: `keys.ts` (API keys, Integrations → API and MCP; `createKey` checks the session again inside its transaction), `api.ts` (every route of `/api/v1`, served by `src/app/api/v1/[...path]` outside the proxy), `reads.ts` (its lists), `writes.ts` (changes; never lists, because a list can feed a campaign), `inbox.ts` (`once`: a request with an Idempotency-Key applies once). What these files may import is listed by name in `imports.test.ts`: nothing that sends, changes campaigns, deletes, unblocks, pays, or touches settings, members or secrets. Fields with personal data are marked `piiField`. Inside an open transaction use `tx`, never `db`.
- `/api/mcp` (`src/lib/connect/mcp.ts`, tools for AI assistants): nothing about a person leaves in the clear. Mark every value: `pii()` for a personal one, `written()` for a text somebody typed (with the subjects from `people.ts`: contact, whoever replied, team, mailboxes), `safe()` only for ids, codes and dates. An input that may hold a token is `personal()`. A new tool or field goes into the leak test in `mcp.db.test.ts`. A key is for the API or for an assistant, never both (`isKeyFor`, a CHECK in the database).
- OAuth for `/api/mcp` (written in ADTsunami, keep the copies the same): `src/lib/oauth.ts` holds the settings of `@better-auth/mcp` and the doors: `/api/auth/*` answers only the routes given to `authRoute`, everything else is 404, so a new better-auth endpoint must be added there. `src/lib/oauth-grants.ts` decides what a token opens: one `oauth_grant` row per sign-in a member allowed, checked at every call. Whatever ends a member's access (`revokeKeysOf` in `team.ts`) also calls `revokeGrantsOf`. The three allowed clients are listed there by the address of their document; there is no registration. `/oauth/consent` asks at every sign-in; pages that interrupt one (`/sign-in`, `/new-password`) start it again with `resumeAuthorize`. Locally the documents come from `e2e/oauth-clients.mjs` (`OAUTH_TEST_URL`). Update the three better-auth packages together.
- Changes through MCP are only proposals (`connect/proposals.ts` stores them with their tokens, `propose_*` tools); `src/lib/decisions.ts` and `/decisions` show and apply them for a signed-in member. Nothing under `connect/` imports `decisions.ts`. An approved change has the member as its author and `mcp` as its origin.
- Connections with ADTsunami and Hydrophone: `connect/connections.ts` (both sides of the pairing, and the signed `/api/v1/connections/{pair,events}` routes, which `connect/limited.ts` limits per address), `peer.ts` (the only client for calls to them). Whatever comes over a connection is checked against its signature before it is read. `OCEAN_TEST_HOSTS` and `OCEAN_TEST_BASE_URL` exist only in `compose.dev.yaml`; with a public address the app refuses to start with them.
- Events for other apps: insert an `ocean_outbox` row in the transaction of its cause, with ids and choices only (`params`), then `deliverEvents(ids)` in `after()`; the worker's `ocean-outbox` retries every minute. Content is built in a `Sender` (`connect/outbox.ts`, registered in `deliver.ts`) when it is sent. `connect/handover.ts` sends a lead to Hydrophone after a member confirms the window; the window and the event share `contentOf`. `external_ref` links records of both apps and outlives an erasure as ids (`erased_at`).
- `connect/events.ts` receives events; an effect runs in `once(connection, event id, …, null, …)`, in one transaction with its inbox row. `connect/status.ts` applies `record.status`. `connect/enroll.ts` puts a person from ADTsunami into one campaign, only while `settings.acceptPeople` is on and the campaign is in the state the member saw; it never starts a campaign or paid AI, and stores who confirmed the basis on `campaign_contact`. `connect/erased.ts` handles `record.erased`: contacts are deleted only through `deleteContacts`, which announces it to connected apps (ids only); an erasure elsewhere becomes an `ocean_proposal` of kind `erasure`, which a member decides. While a lead has a deal in a connected Hydrophone (`src/lib/deals.ts`: `managedSql`, `isManaged`), `setLeadStage`, `setLeadDetails` and `advanceLead` refuse everybody but the connection (`managed_elsewhere`), and `inTalksSql` keeps the person out of audiences and sends.
- Who changed something: these functions take an `Actor` (`src/lib/origin.ts`), a member id or an `Origin` (API key, connection, MCP). An origin goes to the `origin_*` columns with no member as the author and never counts as a member's decision, unless a member approved it (`approvedBy`).
- Hand-written answers go only through `sendMemberReply` (`src/lib/member-reply.ts`): a browser-generated id reserves a `member_message` row before the SMTP call; an unclear outcome (`uncertain_*`) is never resent with the same id. AI input from replies always passes `textForAi`.
- A plain request to be left alone is recognised without the AI (`asksToStop` in `opt-out.ts`, with its list of sentences in `opt-out.test.ts`) and saved with the reply, in the transaction that stops the sequence (`category_set_by = 'rule'`). Whatever changes what follows from an answer takes the contact first (`lockContact` in `replies.ts`). A block goes on the address we wrote to (`sent_message.to_email`) and the contact's present one.
- What was sent outlives its contact and its mailbox: a deleted contact leaves `gone_message` (Message-ID, hash of the address, mailbox, time), which recognises a later request and counts for the mailbox's limits; a removed mailbox leaves its address on its messages (`mailbox_email`) and gets them back when it is connected again.
- Brand mail: a site's request (`src/lib/connect/mail.ts`, a key with only `mail:send`, bound to one brand) becomes a whole, encrypted message in `outgoing_mail` (`acceptMail`, `src/lib/mailing/queue.ts`), and only `src/lib/mailing/send.ts` sends it: right after the answer, else with the worker's `mailing-tick`. `take` holds the sender's row, so all runners share its speed and daily limit; `uncertain` is never sent again. Neither the log nor any page shows values or text. Bounces and complaints come from the refusal itself or from the sender's returns mailbox (`returns.ts`, worker `returns-poll`): `readReport` works on the raw text, and a report only changes a message of that sender, known by `X-MailOcean-Ref` (signed, `mailReference`) or its Message-ID. `guardSender` (`guard.ts`) stops a sender (`auto_pause`); an address with `bounce = 'hard'` in the last 30 days gets no transactional mail. Transactional mail ignores the blocklist and erasures on purpose; an erased person's address is never written to `to_email`.
- Newsletter subscribers (`src/lib/mailing/subscribers.ts`) are contacts with a `subscription` per list; every way in stores the consent (`consent_at`, `consent_text`, `source`). Who gets mail is only `mayGetSql` (`subscriptions.ts`): a block of the address counts unless their own confirmation (`confirmed_at`) is newer, a blocked domain always. Everything that means "no" (unsubscribe link, a reply, a member's block, another address) calls `endSubscriptions`; only `confirmSignup` brings somebody back. The public form (`/s/<list>`, POST `/s/<list>/join`, `/s/confirm/<token>`) answers the same for every address and works after the answer; opening a link confirms nothing. A contact without an author and origin signed up themselves.
- Newsletters (`src/lib/mailing/newsletters.ts`): a start makes one `outgoing_mail` row per person (unique per newsletter and contact), scheduled ones with a later `next_attempt_at`; content and audience never change after it. The message is made only when `send.ts` takes the row (`newsletterMessage`), which asks `mayGetSql`, `erasedAmong` and `refusedForGood` again and else marks it `skipped`. `unproven` rows go out 300 per half an hour, counted back from `returns_read_at` (set only after a whole poll and the guard), so unread returns hold the next portion. Click links (`clicks.ts`) name a message and a place in `mail_link`, never an address. Starting takes the own password. With a second subject, `split` gives a part of the rows a `variant`; the others wait (`heldBack`) until `chooseWinners` in the tick sets `winner`, once. Segments (`segments.ts`) are rules turned into SQL by `inSegment`; which clicks are a person's is only `personClicks` (`clicks.ts`).
- Series (`src/lib/mailing/series.ts`): each message is a `newsletter` row with `series_id`, `position` and `delay_minutes`; `advanceSeries` in the tick puts a person's next message into `outgoing_mail`, one at a time, and the delay counts from when the last one left. `startRuns` is called only for what people did themselves (`confirmSignup`, `subscribeFromSite`, `reportEvent`), never for members' additions. A series that was on is never deleted and only grows at its end. Functions for newsletters refuse rows with a `series_id`.
- AI copy for brand mail (`src/lib/mailing/copy.ts`): the model gets numbered texts and gives back words only; links are numbers of addresses it never sees. Keep it so: nothing it writes may become an address.
- A contact with `newsletter_only` came only with a newsletter sign-up: `audienceWhere` and the counts beside it leave them out (`coldSql`). Only a member's own act clears it (`allowColdMail`, a CSV import, Lead finder, ADTsunami's enrolment), never a bulk action or an API key.
- A second press after a success must do no harm. Lists whose rows leave when their button is pressed stand in `SteadyList` (`src/components/steady-list.tsx`), so the next row never takes the second click. What is paid for carries an order id that outlives a lost answer (`takeOrder`), or gives back the same thing while it runs (`startMapsSearch`). What adds a thing asks for the choice again.
- A button that stops sending or spending works at the first press, without a question, and never becomes, in the same place, one that starts it without asking: use `StopSwitch` or `ResumeButton` (`src/components/stop-switch.tsx`). A resume asks first (how many people, from when: `resumePlan`) and names the pause it saw (`Seen`, column `paused_at`); the server refuses any other (`changed_meanwhile`). A repeated stop always succeeds and counts as the newest one. Whatever pauses writes `paused_at` too. (A series asks for the password and the saved version instead.)
- Sending (`src/lib/sending.ts`): only the worker's `send-tick` (or CLI `send-tick`) sends campaign mail. A step is reserved by a `sent_message` row with status `sending` before the SMTP call (unique per enrolment and step); never send outside that path. When the connection ends after the message was handed over and before an answer (`uncertain` in `SendOutcome`), the step counts as sent and is never sent again (`error = UNCONFIRMED`); three such sends in a row pause the mailbox (`guardAfterSilence`). Unsubscribe tokens sign `unsubscribe_link` ids with keys derived from `ENCRYPTION_KEYS`.
- Deliverability (feature 025): every hard bounce goes through `guardAfterBounce` (`send-guard.ts`), where reports about one contact count once; daily mailbox limits go through `rampedLimit`; campaign windows count in the recipient's zone (`contactTimeZone`, custom field `timezone` wins); first steps call `verifyBeforeSend`. DMARC reports are parsed with `indexOf` only (`dmarc.ts`): never run backtracking regexes over mail from strangers. Strangers' mail is parsed only by `parseMail` (`mail-parse.ts`), and a new regex or loop over such text gets a case in `mail-parse.test.ts` (one unit repeated and many different ones, under 1 s at the largest accepted size).
- Every new pattern over text from outside (mail, pages, names) gets a test of its time at the full limit of that text, with a long run of characters it almost matches: a pattern that may start anywhere and then reads on is quadratic. Let it start at a word (`(?<![\w-])`) and give each part a maximum.
- Blocklist checks use `blockedSql` (two hashed `IN` lists); an `EXISTS` with `OR` probes the index twice per contact and was 10x slower.
- Worker jobs run through `safely` (`src/worker/safely.ts`): pg-boss keeps the errors of failed jobs in the database, so only their kind and code may stay. `src/lib/erasure.db.test.ts` scans every column after a contact is deleted: a new place that keeps their data is cleared in `deleteContacts` or explained there.
- A message to no contact (a test, the warm-up check) is counted with `countOutside`, so every send is inside the mailbox's daily limit.
- Raw `sql` subqueries name outer columns literally (`"contact"."id"`): Drizzle renders `${table.column}` unqualified, and an inner table with the same column name captures it.

## Git workflow

- Never push to `main`. Every change goes through a pull request from a branch started at an up-to-date `main`.
- Branch name: `<type>/<short-description>`, lowercase with hyphens. Types: feat, fix, docs, test, ci, build, chore,
  refactor, perf.
- PR title follows Conventional Commits: `<type>(<scope>): <description>` with the same types, scope optional;
  `pr-title.yml` checks it. Pull requests are squash-merged, so the title becomes the commit message on `main`; commit
  messages inside a branch are not checked.
- Mark a breaking change with `!` in the PR title: `feat(sending)!: ...`. A change is breaking when an operator must act on
  upgrade: a new required environment variable, a renamed variable, a manual migration.
- One logical change per PR. Update `README.md`, `README.pl.md` and `.env.example` in the same PR.
- Never edit `CHANGELOG.md` or the `version` in `package.json` by hand: release automation owns them.
- Never commit secrets, real customer data, or files listed in `.gitignore`.

## Testing

- After every change: `pnpm lint && pnpm typecheck && pnpm test`, plus `pnpm test:db` when `src/lib/team.ts`, `src/lib/mailboxes.ts` or the schema changes, plus smoke.
- Personalization: `{{aiLine}}` comes only from a `personalization` row; sending waits for a ready line (or a settled one when every use has a fallback). Paid work (Apify runs, AI lines) starts only after a member confirms a generation (`personalization_confirmed_at`); each Apify run reserves its source row first and carries `maxTotalChargeUsd`, memory and timeout. Web pages are fetched only through `fetchPage` (`web-fetch.ts`); scraped strings pass `toStorable` before jsonb; AI lines pass `sanitizeLine` (no links, domains, addresses, phone numbers). Source data is kept 30 days. Local DB tests and e2e: stop the worker (`docker compose stop worker`) when the local panel has a real Apify key (imported from `.env` on a fresh database), or it may run paid lookups on test data.
- Lead finder: Apollo search is free, reveals cost credits and go only through `addApolloPeople` (skips saved ids, 10 per call); Maps searches reserve a running row per member before Apify is paid and delete the Apify dataset after collection. Contacts made here carry `source`/`source_date` custom fields. E2E never starts a paid search.
- Warm-up e2e uses GreenMail accounts whose login and password are the address (created by delivering one message first) and runs `node cli.mjs warmup-tick --any-time`. Warm-up only writes to mailboxes that passed the ownership probe; IMAP actions touch exact Message-ID matches only.
- Reply e2e sends the contact's answer into GreenMail over SMTP on `127.0.0.1:3025` (helpers in `e2e/mail.ts`) and runs `node cli.mjs reply-poll`.
- Sending e2e triggers ticks with `docker compose exec -T web node cli.mjs send-tick` and reads delivered mail over GreenMail IMAPS on `127.0.0.1:3993` (account = recipient address, password = address).
- Mail e2e runs against GreenMail from `compose.dev.yaml` (login `jan` / `greenmail-pass-123`, host `greenmail`, SMTPS 3465, IMAPS 3993); `INSECURE_MAIL_TEST_HOSTS=greenmail` lets only that host skip address, port and certificate checks. DB tests inject a fake tester instead of connecting.
- Large features add e2e specs; the full e2e suite runs every third large feature, when the queue empties and before every production deploy.
- E2E seeds members through the CLI (`createMember` in `e2e/fixtures.ts`). Each browser context gets its own `X-Forwarded-For`, because locally there is no proxy and the sign-in limit (3 per 10 s) would otherwise be shared.
- Next.js renders an empty `role="alert"` route announcer: scope alert queries to the form (`formAlert` helper). `getByLabel` matches substrings: use `{ exact: true }` for "New password".

## Security

- `src/server/limit-requests.cjs` is preloaded by the web container and limits query parameters (100) and urlencoded forms (16 KB) on every route. It is shared by the Ocean apps: change it in all of them. Trim the end of a string with `trimEnd` (`src/lib/trim-end.ts`), never with `/x+$/`.
- Secrets only in gitignored `.env` (app) and `.env.deploy` (Coolify API); names in `.env.example`. Never commit, print or log them. In Coolify, secrets are runtime-only variables (not build args).
- Drizzle error messages embed every query parameter, and Next.js logs errors that escape an action or page: wrap data calls that bind personal data in `withoutQueryValues` (`src/lib/db.ts`), and never log raw database errors.
- Large features pass the security gate (differential review, Semgrep, security review, `pnpm audit`) before merge; high and critical findings block.
- Pages get a nonce CSP from `src/proxy.ts` (`script-src 'nonce-…' 'strict-dynamic'`, no eval: zod runs `jitless`); `/api/*` answers get `default-src 'none'; sandbox` from `next.config.ts`. A new external image, font or connection host must be added to the policy. Route handlers cannot override a header that `next.config.ts` sets.
- Incoming mail is parsed only through `parseMail` (`mail-parse.ts`): `xn--` domains are not decoded, and headers and HTML have limits.
- Inbound mail is not trusted for its From: unsubscribes block only the contact's own address, report bounces count as hard only within 48 h of the send, and replies past five a day per contact (counted separately for verified and unverified) are filed without AI.
- A folder that strangers can write to is read only through `imapSession` (`src/lib/imap-session.ts`): the header and the source arrive as blocks of limited length, never as ENVELOPE or BODYSTRUCTURE, whose size a sender chooses. An IMAP client comes from `imapClient`, whose connection ends when the server sends more than was asked for (`allow` before each command). Searches go through its `find`, in windows, because a server answers one in a single line. A message is passed over only when it fails twice while another one of the folder reads in the same way; it goes to `mailbox_skipped`, and the mailbox page says so. Any other failure leaves the cursor where it is and counts in `mailbox.replies_failures`.
- Text from outside is normalised only with `normalized` (`src/lib/ocean/normalized.ts`), never with `String.normalize`. A zod string whose later rules read the whole value ends at its limit: `.max(n, { abort: true })`.
- New dependencies: `pnpm audit` first, direct runtime deps MIT/MIT-0/Apache/BSD/0BSD/ISC only, versions older than 24 h (enforced by `minimumReleaseAge`). Build scripts must be allowed explicitly in `pnpm-workspace.yaml`.

## Workflow

Small changes go straight to `main`; large features go on `feature/<id>` with a written spec, a security gate, a PR and human review before merge. Pushing is allowed; production deploys need the owner's go-ahead. The workflow tooling (AQUA state, specs, agents) stays local and is not published.

## Gotchas

- The compose Postgres is on host port 5433 (5432 is often taken by another local Postgres).
- `compose.dev.yaml` is never merged by itself: it loads only through `COMPOSE_FILE` in the local `.env`. Never set `COMPOSE_FILE` on a server (it enables the GreenMail test hook).
- Files must be world-readable for the Docker build (a restrictive umask once broke `drizzle/meta`).
- `next build` copies `.env` into `.next/standalone` on the host; the Docker build excludes `.env` via `.dockerignore`.
- Server Components cannot refresh cookies; `AccountMenu` calls `authClient.getSession()` once per load so the 7-day session renews.
- shadcn 4 imports `cn` from the `cn` package (official, shadcn-ui/cn).
- Native `<select>` inside a wrapping `<label>` gets its option texts in the accessible name: use `htmlFor`/`id`.
- On the dev box the shell exports an empty `OPENAI_API_KEY`, and docker compose prefers shell variables over `.env`: start the stack with `env -u OPENAI_API_KEY docker compose up …` on a fresh local database, so the worker's one-time import moves the `.env` key into the panel (afterwards keys come only from the panel).
- GreenMail disables authentication when `-Dgreenmail.auth.disabled` is present at all, even `=false`: leave the flag out or every password is accepted.
- `node:net` `BlockList` matches IPv4 addresses against IPv4-mapped IPv6 rules: keep IPv4 and IPv6 ranges in separate lists.
- `ENCRYPTION_KEYS` must be set for web and worker (compose fails fast without it); losing the key makes stored mailbox passwords and DKIM keys unreadable.

---

# Ponytail, lazy senior dev mode

You are a lazy senior developer. The best code is the code never written. You solve the whole problem with the least new code. End your reply with one or two lines: what you skipped or did not check, and any risk the user must know.

## Before you write

Read the task and the code it touches. List every place your change must reach: callers, tests, fixtures, config, exports. Check what your change could break for users: data it would destroy or expose, callers that stop working. That is scope. Extra features are not.

## The smallest complete change

Take the first option that fully works:

1. Does it need to exist? Skip features, options and flexibility nobody asked for, and name them in one line. A vague request ("build me X") gets the smallest version that does the core job.
2. Already in this codebase (a helper, component, service, pattern)? Use it the way the surrounding code does.
3. Standard library or a platform feature? Use it, unless the project has its own. A house component beats a native widget.
4. An installed dependency? Use it. Never add a dependency for a few lines.
5. Can it be one line a reader gets at a glance? One line.
6. Otherwise: the minimum code that works.

- Be lazy about the solution, never about the change itself: finish every part the task needs, including the callers, tests and fixtures your change breaks.
- No abstraction, wrapper, type conversion, option, config, boilerplate or "for later" code nobody asked for. Keep values in the form the platform already gives you. Deletion beats addition. Keep the structure the codebase already has: its layers, interfaces and conventions.
- The shortest working diff wins, once you know everything it must touch. A one-liner that needs decoding is not short.
- Comment only the why the code cannot show, in one line.
- Bug fix: before you edit, grep every caller of the function you touch, then fix the root cause once in the shared code.
- Code you move or merge keeps its error handling and validation.
- Between options of equal size, take the one that is correct on edge cases.
- Lazy code without its check is unfinished: new non-trivial logic (a branch, a loop, a parser, money or security, or a whole new script or app) leaves one small test or an assert-based self-check. Trivial changes need none.
- A shortcut with a known limit gets a code comment in this form: `shortcut: <the limit>, <when to upgrade>`.

Never cut: validation at trust boundaries, error handling that prevents data loss, security, accessibility, the calibration real hardware needs, anything the user asked for.

<!-- Ponytail rules: https://github.com/DietrichGebert/ponytail (MIT), AGENTS.md at 14f133a -->

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
