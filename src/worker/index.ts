import { PgBoss } from "pg-boss";
import { checkAllDomains, checkAllMailboxes } from "@/lib/mailboxes";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is not set");

const boss = new PgBoss(databaseUrl);
boss.on("error", (error) => console.error("pg-boss error", error instanceof Error ? error.message : error));

await boss.start();

// Mailbox logins every 6 hours, domain DNS and blocklists once a day (Europe/Warsaw).
const schedules = [
  { name: "mailbox-health", cron: "0 */6 * * *", run: checkAllMailboxes },
  { name: "domain-dns", cron: "30 4 * * *", run: () => checkAllDomains() },
];
for (const { name, cron, run } of schedules) {
  // Each mailbox test is capped at 20 s per protocol and runs 5 at a time, so an hour covers hundreds of mailboxes.
  await boss.createQueue(name, { expireInSeconds: 3600 });
  await boss.schedule(name, cron, null, { tz: "Europe/Warsaw" });
  await boss.work(name, async () => {
    const count = await run();
    console.log(`${name}: checked ${count}`);
  });
}
console.log("worker ready");

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, async () => {
    console.log(`${signal} received, stopping worker`);
    await boss.stop();
  });
}
