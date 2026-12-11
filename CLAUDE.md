@AGENTS.md

# Claude Code specifics

## Workflow entry points

- `/aqua` (or `/aqua next`) runs the next AQUA step from `.aqua/state.json`; `/aqua <request>` sizes a change and runs the feature loop.
- Spec Kit skills for large features: `speckit-specify` → `speckit-clarify` → `speckit-checklist` → `speckit-plan` → `speckit-tasks` → `speckit-analyze` → `speckit-implement`; `speckit-converge` when code and spec drift.
- Ponytail plugin is on (`/ponytail-review` on a diff before closing a feature).

## Project agents (`.claude/agents/`)

| Agent | Use for | Model |
|---|---|---|
| researcher | approach, packages, pitfalls with sources, before a large feature (read-only) | sonnet |
| architect | spec → smallest plan with `[P]` parallel tasks (read-only) | opus |
| implementer | one task from `tasks.md` with tests; may add packages the plan names after `pnpm audit`; never commits | opus |
| security-reviewer | security gate on the diff; high/critical findings block | opus |
| test-runner | lint, types, unit, db, smoke, e2e and failure diagnosis | sonnet |
| designer | every UI change against DESIGN.md, browser check at 390/1440 px, a11y | opus |

Independent `[P]` tasks may run as parallel implementers in separate worktrees.

## Skills to use here

- Security: `security-requirement-extraction` (spec), `sharp-edges` (plan), `security-and-hardening` (implementation), `differential-review` + `semgrep` + `security-review` (gate), `owasp-top-10-testing` / Strix only against the local stack, before the first big release.
- UI: `impeccable`, `frontend-design`, `ui-ux-pro-max`, `web-design-guidelines`, `accessibility-review`.
- Docs: Next.js docs in `node_modules/next/dist/docs/`; context7 for other libraries.

## MCP servers (`.mcp.json`)

`next-devtools` (running dev server errors, routes, logs), `playwright` (browser checks), `shadcn` (component registry). Approve them on first use.

## Needs the owner's go-ahead

- Production deploys (Coolify), creating or changing Coolify resources, DNS.
- Merging a large feature's PR (human review first).
- Anything that writes or prints secrets; the first production member is created by the owner (they type the password).
- Deleting data or caches that belong to other projects on the dev box (the root disk is nearly full).

Pushing branches and `main` is allowed (`git.autoPush`).
