import { sql } from "drizzle-orm";
import { PgBoss } from "pg-boss";
import { apifyConfigured } from "@/lib/apify";
import { importFromEnv } from "@/lib/app-secrets";
import { checkAllDomains, checkAllMailboxes, recheckMailboxes } from "@/lib/mailboxes";
import { db, withoutQueryValues } from "@/lib/db";
import { purgeEnrichment } from "@/lib/enrichment";
import { personalizeTick } from "@/lib/personalization";
import { collectMapsSearches, purgeMapsSearches } from "@/lib/prospects";
import { purgeReports } from "@/lib/dmarc";
import { pollAllMailboxes, pollLine, purgeGone, purgeSkipped } from "@/lib/replies";
import { cleanUpOauth } from "@/lib/oauth-grants";
import { pollAllReturns } from "@/lib/mailing/returns";
import { purgeMail, runMailingTick } from "@/lib/mailing/send";
import { sendWaitingNotices } from "@/lib/send-guard";
import { runSendTick } from "@/lib/sending";
import { runWarmupTick, startRequestedWarmups } from "@/lib/warmup";
import { verifyPending } from "@/lib/verification";
import { purgePairing } from "@/lib/connect/connections";
import { deliverEvents } from "@/lib/connect/deliver";
import { retryAllErasures } from "@/lib/connect/erased";
import { purgeInbox } from "@/lib/connect/inbox";
import { purgeProposals } from "@/lib/decisions";
import { beat, beating, failure, withTimeout } from "@/worker/job";
import { safely } from "@/worker/safely";

const databaseUrl = process.env.DATABASE_URL;
// Fail at start, not at the first send: mail needs the key material and absolute unsubscribe links.
for (const name of ["DATABASE_URL", "ENCRYPTION_KEYS", "BETTER_AUTH_URL"]) if (!process.env[name]) throw new Error(`${name} is not set`);
if (!databaseUrl) throw new Error("DATABASE_URL is not set");

const boss = new PgBoss(databaseUrl);
boss.on("error", (error) => console.error("pg-boss error", error instanceof Error ? error.message : error));

await boss.start();
// Keys still set on the server move into the panel once; from then on only the panel counts.
const imported = await withoutQueryValues(importFromEnv());
if (imported.length) console.log(`moved from server settings into the panel: ${imported.join(", ")}`);

/** Each run returns a log line, or null when there is nothing worth logging. */
const schedules: { name: string; cron: string; expireInSeconds: number; run: (signal: AbortSignal) => Promise<string | null> }[] = [
  // Mailbox logins every 6 hours (those that fail sooner, in between), domain DNS and blocklists once a day (Europe/Warsaw). Each mailbox test is
  // capped at 20 s per protocol and runs 5 at a time, so an hour covers hundreds of mailboxes.
  { name: "mailbox-health", cron: "0 */6 * * *", expireInSeconds: 3600, run: () => withoutQueryValues(checkAllMailboxes()) },
  { name: "mailbox-recheck", cron: "3-58/5 * * * *", expireInSeconds: 900, run: () => withoutQueryValues(recheckMailboxes()) },
  { name: "domain-dns", cron: "30 4 * * *", expireInSeconds: 3600, run: async () => `checked ${await withoutQueryValues(checkAllDomains())}` },
  // Every minute each mailbox may send one message; a tick is bounded by one 60 s send per mailbox.
  {
    name: "send-tick",
    cron: "* * * * *",
    expireInSeconds: 900,
    run: async (signal) => {
      await withoutQueryValues(sendWaitingNotices());
      const s = await withoutQueryValues(runSendTick(undefined, undefined, signal));
      return s.sent + s.bounced + s.failed + s.stopped ? `sent ${s.sent}, bounced ${s.bounced}, failed ${s.failed}, stopped ${s.stopped}` : null;
    },
  },
  // The brands' mail that did not go out right after its request, every minute; each brand on its own.
  {
    name: "mailing-tick",
    cron: "* * * * *",
    expireInSeconds: 900,
    run: async (signal) => {
      const handled = await withoutQueryValues(runMailingTick(undefined, signal));
      return handled ? `handled ${handled}` : null;
    },
  },
  // Replies, auto-replies and bounces every 5 minutes; each folder (inbox, spam) is capped at 120 s, three mailboxes at a time.
  {
    name: "reply-poll",
    cron: "*/5 * * * *",
    expireInSeconds: 1800,
    run: async (signal) => pollLine(await withoutQueryValues(pollAllMailboxes(undefined, undefined, signal))),
  },
  // Bounces and complaints about the brands' mail, every 5 minutes; each mailbox is capped at 120 s.
  {
    name: "returns-poll",
    cron: "*/5 * * * *",
    expireInSeconds: 900,
    run: async (signal) => {
      const { senders, applied } = await withoutQueryValues(pollAllReturns(undefined, signal));
      return applied ? `read ${senders} mailboxes, applied ${applied} reports` : null;
    },
  },
  // Warm-up between our own mailboxes every 5 minutes: arrivals first (placement, filing, answers), then due sends.
  {
    name: "warmup-tick",
    cron: "*/5 * * * *",
    expireInSeconds: 1800,
    run: async (signal) => {
      const s = await withoutQueryValues(runWarmupTick({ signal }));
      return s.sent + s.replied + s.inspected + s.failed ? `sent ${s.sent}, replied ${s.replied}, checked ${s.inspected}, failed ${s.failed}` : null;
    },
  },
  // Address verification every 5 minutes (only with a MillionVerifier key): new contacts and first messages due soon.
  {
    name: "verify-contacts",
    cron: "*/5 * * * *",
    expireInSeconds: 1800,
    run: async (signal) => {
      const s = await withoutQueryValues(verifyPending(undefined, signal));
      return s && s.checked + s.failed ? `verified ${s.checked}, invalid ${s.invalid}, failed ${s.failed}` : null;
    },
  },
  // Warm-up starts members asked for, every minute: each address is proved with a probe (up to a minute), five at once.
  {
    name: "warmup-start",
    cron: "* * * * *",
    expireInSeconds: 600,
    run: async () => {
      const s = await withoutQueryValues(startRequestedWarmups());
      return s.claimed ? `warm-up started ${s.started} of ${s.claimed}` : null;
    },
  },
  // AI opening lines every minute: sources are fetched in batches, a few lines are written per run.
  {
    name: "personalize-tick",
    cron: "* * * * *",
    expireInSeconds: 900,
    run: async (signal) => {
      const s = await withoutQueryValues(personalizeTick({ signal }));
      return s.fetched + s.started + s.collected + s.written + s.failed
        ? `fetched ${s.fetched}, runs started ${s.started}, runs collected ${s.collected}, lines ${s.written}, failed ${s.failed}`
        : null;
    },
  },
  // Lead-finder Maps runs nobody opened are collected, so results are kept and members are not blocked.
  {
    name: "maps-collect",
    cron: "*/5 * * * *",
    expireInSeconds: 1800,
    run: async () => {
      const checked = (await apifyConfigured()) ? await withoutQueryValues(collectMapsSearches()) : 0;
      return checked ? `checked ${checked}` : null;
    },
  },
  // Events for other Ocean apps: the web sends them at once, this is for those that failed and are due again.
  {
    name: "ocean-outbox",
    cron: "* * * * *",
    expireInSeconds: 900,
    run: async () => {
      const sent = await withoutQueryValues(deliverEvents());
      return sent ? `tried ${sent} events` : null;
    },
  },
  // AI assistants signed in with OAuth: expired tokens and sign-ins nothing works for any more. Daily.
  {
    name: "oauth-cleanup",
    cron: "37 3 * * *",
    expireInSeconds: 600,
    run: async () => {
      await withoutQueryValues(cleanUpOauth());
      return null;
    },
  },
  // What the sources said about contacts, and lead-finder searches, are kept 30 days.
  {
    name: "enrichment-purge",
    cron: "15 3 * * *",
    expireInSeconds: 3600,
    run: async () => {
      await withoutQueryValues(purgeInbox());
      await withoutQueryValues(purgeSkipped());
      await withoutQueryValues(purgeGone());
      await withoutQueryValues(purgeReports());
      await withoutQueryValues(purgeMail());
      await withoutQueryValues(purgeProposals());
      await withoutQueryValues(retryAllErasures());
      await withoutQueryValues(purgePairing());
      return `deleted ${await withoutQueryValues(purgeEnrichment())} source records, ${await withoutQueryValues(purgeMapsSearches())} map searches`;
    },
  },
];
for (const { name, cron, expireInSeconds, run } of schedules) {
  await boss.createQueue(name, { expireInSeconds });
  await boss.schedule(name, cron, null, { tz: "Europe/Warsaw" });
  await boss.work(
    name,
    safely(beating(async (signal) => {
      const line = await run(signal).catch((error) => {
        // pg-boss keeps the failure in the database only.
        console.error(`${name}: failed (${failure(error)})`);
        throw error;
      });
      if (line) console.log(`${name}: ${line}`);
    })),
  );
}
console.log("worker ready");

// Heartbeat for the container healthcheck (compose.yaml): rewritten whenever pg-boss hands out a job (beating) and
// every 30 s while the database answers within 5 s.
async function heartbeat() {
  try {
    await withTimeout(db.execute(sql`select 1`), 5_000);
  } catch (error) {
    console.error("worker database ping failed", error instanceof Error ? error.message : error);
    return;
  }
  await beat();
}
await heartbeat();
const heartbeatTimer = setInterval(heartbeat, 30_000);

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, async () => {
    console.log(`${signal} received, stopping worker`);
    clearInterval(heartbeatTimer);
    await boss.stop();
  });
}
