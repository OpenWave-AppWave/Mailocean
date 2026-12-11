<!--
Sync Impact Report
- Version: 1.1.1 -> 1.2.0 (MIT-0 and 0BSD added to the licence allowlist)
- Principles added: I. Smallest Complete Change, II. Security Is Part of the Work,
  III. Tested Before Done, IV. Respectful Sending, V. Design System for UI
- Sections added: Technical Constraints, Development Workflow, Governance
- Templates: plan/spec/tasks templates read this file at runtime; no edits required
- Deferred: none
- History: 1.0.0 initial ratification; 1.1.0 dependency policy; 1.1.1 licence scope (2026-12-11)
-->
# MailOcean Constitution

## Core Principles

### I. Smallest Complete Change
Every change solves the whole task with the least new code, following the Ponytail rules in `AGENTS.md`.
Reuse what the codebase, the standard library, the platform or an installed dependency already provides
before writing anything new. No speculative options, abstractions or "for later" code. Never cut
validation at trust boundaries, error handling that prevents data loss, security or accessibility.

### II. Security Is Part of the Work
MailOcean holds mailbox credentials, contact data and email content, so security is designed in, not
added later. Mailbox passwords are encrypted at rest and never logged or returned to the client.
Every external input (CSV imports, inbound email, AI output, form fields) is untrusted and validated.
Secrets live only in environment variables or gitignored env files, never in commits, specs, logs or
the AQUA state file. Large features pass the security gate (differential review, Semgrep,
security review, dependency audit) and close no high or critical finding unresolved.

### III. Tested Before Done
A feature is done only when lint, typecheck, the unit suite and the smoke tests pass. Branching
business rules, parsers, sending limits, scheduling, permissions and anything that was a bug ship with
a test. Large features add e2e specs for their user-facing behaviour; the full e2e suite runs after
every third large feature, when the feature queue empties, and before any production deploy. Tests are
never deleted, skipped or weakened to get a green run.

### IV. Respectful Sending
The product sends email on behalf of its users to people who did not ask for it, so sending behaviour
protects recipients and mailbox reputation: per-mailbox daily limits and spacing, sequences stop on
reply, every message carries a working unsubscribe link, and unsubscribed or bounced addresses go to a
global suppression list that is checked before every send. No open-tracking pixels.

### V. Design System for UI
User interface work follows `DESIGN.md`. Features do not invent new tokens; a needed token is added to
`DESIGN.md` first. UI features are reviewed against web interface guidelines and WCAG 2.1 AA before
they close.

## Technical Constraints

- TypeScript throughout. Next.js (App Router) for UI and HTTP, a separate long-running Node worker for
  sending, IMAP polling and AI calls. One Docker image runs both.
- PostgreSQL is the only datastore: application data through Drizzle ORM, jobs through pg-boss. Jobs
  that belong to a row are enqueued in the same transaction as the row.
- Mailboxes connect over SMTP (send) and IMAP (replies), Google included via app passwords.
- AI calls go through the Vercel AI SDK with structured output; prompts are user-editable data, and AI
  output is treated as untrusted input.
- Commands for install, dev, build, lint, typecheck, unit, smoke and e2e are defined in
  `.aqua/state.json` and `package.json`; nothing else is the source of truth for how to run things.
- Dependencies: direct runtime dependencies use permissive licences only (MIT, MIT-0, Apache-2.0, BSD, 0BSD, ISC);
  dev-only tools and transitive dependencies of the framework may use other open licences (for
  example MPL-2.0 axe-core, LGPL-3.0 libvips via sharp, CC-BY-4.0 caniuse-lite) and are listed when first added. pnpm installs
  only versions published at least 24 hours ago; every new dependency passes `pnpm audit` before it
  is added, and an accepted advisory is recorded with its reason.

## Development Workflow

- Small changes (bug fixes, contained tweaks) follow the lean path: smallest change, security check
  on the diff, lint, unit and smoke tests.
- Large changes (new capability, data model or API change, anything touching auth, credentials or
  personal data) go through research, user questions, the full Spec Kit flow (specify, clarify,
  checklist, plan, tasks, analyze), implementation, the security gate, review and tests.
- Actions outside the machine (pushing, deploying, creating remote resources) require the
  maintainer's go-ahead unless a standing permission is recorded in `.aqua/state.json`.

## Governance

This constitution supersedes other practices in this repository. Amendments are made through
`/speckit-constitution`, recorded with a version bump (MAJOR for removed or redefined principles,
MINOR for added principles or sections, PATCH for wording) and reflected in dependent templates. Every
plan and review checks compliance with these principles; any deviation is justified in the plan's
complexity tracking.

**Version**: 1.2.0 | **Ratified**: 2026-12-11 | **Last Amended**: 2026-12-11
