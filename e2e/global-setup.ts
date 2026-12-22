import { execFileSync } from "node:child_process";

/**
 * Specs create a fresh member each (unique @example.com address) and never remove them. Members left by earlier runs
 * pile up on the team page and in team-wide queries, which slows tests down run after run: they are deactivated here.
 * Campaigns of test members (these and the DB tests') are removed too: every sending tick serves the active ones, and the
 * statistics list only the first 200. Everything from the last hour is kept (another run may still use it).
 */
export default function globalSetup() {
  // Another target (production smoke) has no local database to tidy.
  if (process.env.BASE_URL) return;
  execFileSync(
    "docker",
    [
      "compose", "exec", "-T", "db", "psql", "-U", "mailocean", "-d", "mailocean",
      "-c", `delete from campaign where created_at < now() - interval '1 hour' and created_by_id in (select id from "user" where email like '%@example.com' or email like '%@db-test.example');`,
      "-c", `update "user" set deactivated_at = now() where deactivated_at is null and email like '%@example.com' and created_at < now() - interval '1 hour';`,
    ],
    { encoding: "utf8" },
  );
}
