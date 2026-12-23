import { randomBytes } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mailbox, warmupMessage } from "@/db/schema";
import { db } from "@/lib/db";
import { connectMailbox } from "@/lib/mailboxes";
import type { OutgoingMail, Sender } from "@/lib/sending";
import { createMember } from "@/lib/team";
import { type Inspector, requestWarmup, runWarmupTick, saveWarmup, startRequestedWarmups, stopWarmup, warmupQuota, warmupStatus } from "@/lib/warmup";
import { warmupMessage as composeWarmup, warmupReply } from "@/lib/warmup-content";
import { signedIn } from "@/test/signed-in";

const tag = () => randomBytes(4).toString("hex");
let actor: string;
const boxes: string[] = [];

beforeAll(async () => {
  const created = await createMember(`warmup-actor.${tag()}@db-test.example`, "Actor", "db-test-password-1234");
  if (!created.ok) throw new Error(created.error);
  actor = created.userId;
  // Warm-up looks at every enabled mailbox: start from a pool that holds only this file's mailboxes.
  await db.update(mailbox).set({ warmupEnabled: false });
});

afterAll(async () => {
  await db.update(mailbox).set({ warmupEnabled: false }).where(inArray(mailbox.id, boxes));
  await db.$client.end();
});

/** Turns warm-up on the way members do: queued, then started by the worker's run with the given probe. */
async function enable(ids: string[], limits: { dailyMax: number; replyRate: number }, at: Date, check: (box: typeof mailbox.$inferSelect) => Promise<boolean>) {
  for (const id of ids) await saveWarmup(id, { enabled: true, ...limits }, at);
  return startRequestedWarmups(check, () => at, ids);
}

async function addMailbox(domain: string) {
  const box = await connectMailbox(
    await signedIn(actor),
    {
      email: `warm.${tag()}@${domain}`,
      provider: "generic",
      password: "p",
      displayName: "Ola",
      smtp: { host: "smtp.example.test", port: 465 },
      imap: { host: "imap.example.test", port: 993 },
      username: "u",
      dailyLimit: 50,
      minIntervalMinutes: 1,
      signature: null,
    },
    async () => ({ smtp: null, imap: null }),
  );
  if (!box.ok) throw new Error(box.error);
  boxes.push(box.id);
  return box.id;
}

const outbox: OutgoingMail[] = [];
const sender: Sender = async (mail) => {
  outbox.push(mail);
  return { ok: true };
};
const owned = async () => true;
// Noon in Warsaw: inside the sending hours.
const noon = new Date("2026-12-14T11:00:00Z");

describe("warm-up content and ramp", () => {
  it("writes plain messages without links, signed with the sender's name", () => {
    for (let i = 0; i < 50; i++) {
      const m = composeWarmup("Ola Nowak");
      expect(m.subject.length).toBeGreaterThan(3);
      expect(m.text).toMatch(/Ola Nowak\n$/);
      expect(m.text).not.toMatch(/https?:|www\.|@/);
      expect(warmupReply("Ola Nowak")).toMatch(/Ola Nowak\n$/);
    }
  });

  it("starts at 2 a day, adds 2 a day and stops at the maximum", () => {
    const start = new Date("2026-12-10T09:00:00Z");
    expect(warmupQuota(null, 20, noon)).toBe(0);
    expect(warmupQuota(start, 20, start)).toBe(2);
    expect(warmupQuota(start, 20, new Date("2026-12-13T09:00:00Z"))).toBe(8);
    expect(warmupQuota(start, 5, new Date("2026-12-30T09:00:00Z"))).toBe(5);
  });
});

describe("runWarmupTick", () => {
  it("sends across domains, files arrivals, answers once and keeps to the quota and hours", async () => {
    const domainA = `a-${tag()}.example`;
    const a1 = await addMailbox(domainA);
    const a2 = await addMailbox(domainA);
    const b = await addMailbox(`b-${tag()}.example`);
    await enable([a1, a2, b], { dailyMax: 20, replyRate: 30 }, noon, owned);
    const ours = new Set([a1, a2, b]);
    const emails = new Map((await db.select({ id: mailbox.id, email: mailbox.email }).from(mailbox).where(inArray(mailbox.id, [...ours]))).map((r) => [r.email, r.id]));

    // Night in Warsaw: nothing is sent.
    expect((await runWarmupTick({ sender, inspector: async () => new Map(), now: new Date("2026-12-14T02:00:00Z") })).sent).toBe(0);

    const before = outbox.length;
    const first = await runWarmupTick({ sender, inspector: async () => new Map(), now: noon, random: () => 0, anyTime: true });
    expect(first.sent).toBe(3);
    const sent = outbox.slice(before);
    // Each a-mailbox writes to the b-domain mailbox; nobody writes to itself.
    for (const mail of sent) expect(emails.get(mail.to.address)).not.toBe(emails.get(mail.from.address));
    expect(sent.filter((m) => emails.get(m.to.address) === b)).toHaveLength(2);
    expect(sent.every((m) => m.copyToSent === false && !m.message.headers["In-Reply-To"])).toBe(true);

    // Arrivals: the first one was in spam, the rest in the inbox; random 0 answers every original once.
    const rows = await db.select().from(warmupMessage).where(inArray(warmupMessage.fromMailboxId, [...ours]));
    const spamId = rows[0].messageId;
    const inspector: Inspector = async (_box, ids) => new Map(ids.map((id) => [id, id === spamId ? "spam" : "inbox"] as const));
    // b received two messages but answers once per round; answers count towards the day's quota of 2.
    const second = await runWarmupTick({ sender, inspector, now: new Date(noon.getTime() + 10 * 60_000), random: () => 0, anyTime: true });
    expect(second).toMatchObject({ inspected: 3, replied: 2 });
    const replies = outbox.slice(before + 3).filter((m) => m.message.headers["In-Reply-To"]);
    expect(replies).toHaveLength(2);
    expect(replies.every((m) => m.message.subject.startsWith("Re: "))).toBe(true);
    // Answers are never answered, and nobody goes past the quota.
    for (let i = 0; i < 3; i++) await runWarmupTick({ sender, inspector, now: new Date(noon.getTime() + (20 + i) * 60_000), random: () => 0, anyTime: true });
    for (const id of ours) expect((await warmupStatus(id, new Date(noon.getTime() + 30 * 60_000)))?.sentToday).toBe(2);
    const all = await db.select({ id: warmupMessage.id, parentId: warmupMessage.parentId }).from(warmupMessage).where(inArray(warmupMessage.fromMailboxId, [...ours]));
    const parentOf = new Map(all.map((r) => [r.id, r.parentId]));
    for (const r of all) if (r.parentId) expect(parentOf.get(r.parentId)).toBeNull();

    const status = await warmupStatus(rows[0].fromMailboxId, new Date(noon.getTime() + 30 * 60_000));
    expect(status).toMatchObject({ enabled: true, day: 1, quota: 2, sentToday: 2 });
    expect(status?.spam).toBe(1);
  });

  it("counts a message missing after six hours and restarts the ramp when turned on again", async () => {
    const x = await addMailbox(`x-${tag()}.example`);
    const y = await addMailbox(`y-${tag()}.example`);
    await db.update(mailbox).set({ warmupEnabled: false }).where(and(inArray(mailbox.id, boxes), eq(mailbox.warmupEnabled, true)));
    await enable([x, y], { dailyMax: 10, replyRate: 0 }, noon, owned);
    await runWarmupTick({ sender, inspector: async () => new Map(), now: noon, random: () => 0.5, anyTime: true });
    // 21:00 in Warsaw: past the sending hours, so this run only checks arrivals.
    const later = new Date(noon.getTime() + 9 * 60 * 60_000);
    expect((await runWarmupTick({ sender, inspector: async () => new Map(), now: later, random: () => 0.5 })).inspected).toBe(2);
    const placements = await db.select({ placement: warmupMessage.placement }).from(warmupMessage).where(inArray(warmupMessage.fromMailboxId, [x, y]));
    expect(placements.every((p) => p.placement === "missing")).toBe(true);

    await stopWarmup([x], later);
    // An address the login does not receive cannot join; the reason stays for the mailbox page.
    expect(await enable([x], { dailyMax: 10, replyRate: 0 }, later, async () => false)).toEqual({ claimed: 1, started: 0 });
    expect((await db.select({ enabled: mailbox.warmupEnabled, error: mailbox.warmupError, requested: mailbox.warmupRequestedAt }).from(mailbox).where(eq(mailbox.id, x)))[0]).toEqual({ enabled: false, error: "warmup_unverified", requested: null });
    const restart = new Date("2026-12-20T10:00:00Z");
    expect(await enable([x], { dailyMax: 10, replyRate: 0 }, restart, owned)).toEqual({ claimed: 1, started: 1 });
    expect((await warmupStatus(x, restart))?.quota).toBe(2);
  });
});

describe("unreachable recipients", () => {
  it("stops warm-up for a mailbox whose last five arrivals never showed up", async () => {
    const p = await addMailbox(`p-${tag()}.example`);
    const q = await addMailbox(`q-${tag()}.example`);
    await db.update(mailbox).set({ warmupEnabled: false }).where(inArray(mailbox.id, boxes));
    await enable([p, q], { dailyMax: 40, replyRate: 0 }, noon, owned);
    // Five days of one message each from p to q, none of them ever found.
    for (let day = 0; day < 5; day++) {
      const at = new Date(noon.getTime() + day * 86_400_000);
      await runWarmupTick({ sender, inspector: async () => new Map(), now: at, random: () => 0.5, anyTime: true });
      await runWarmupTick({ sender, inspector: async () => new Map(), now: new Date(at.getTime() + 7 * 3_600_000), random: () => 0.5 });
    }
    const [row] = await db.select({ enabled: mailbox.warmupEnabled }).from(mailbox).where(eq(mailbox.id, q));
    expect(row.enabled).toBe(false);
  });
});

describe("queued start", () => {
  it("never blocks the member, skips broken mailboxes and lets a stop during the probe win", async () => {
    const ok = await addMailbox(`ok-${tag()}.example`);
    const broken = await addMailbox(`br-${tag()}.example`);
    const stopped = await addMailbox(`st-${tag()}.example`);
    await db.update(mailbox).set({ status: "connection_failed" }).where(eq(mailbox.id, broken));
    expect(await requestWarmup([ok, broken, stopped], noon)).toBe(3);
    // Requesting again changes nothing for a mailbox already queued or on.
    const probe = async (box: typeof mailbox.$inferSelect) => {
      if (box.id === stopped) await stopWarmup([stopped]);
      return true;
    };
    expect(await startRequestedWarmups(probe, () => noon, [ok, broken, stopped])).toEqual({ claimed: 3, started: 1 });
    const rows = await db.select({ id: mailbox.id, enabled: mailbox.warmupEnabled, error: mailbox.warmupError, requested: mailbox.warmupRequestedAt }).from(mailbox).where(inArray(mailbox.id, [ok, broken, stopped]));
    expect(rows.find((r) => r.id === ok)).toMatchObject({ enabled: true, error: null, requested: null });
    expect(rows.find((r) => r.id === broken)).toMatchObject({ enabled: false, error: "mailbox_unavailable", requested: null });
    expect(rows.find((r) => r.id === stopped)).toMatchObject({ enabled: false, error: null, requested: null });
    expect(await requestWarmup([ok], noon)).toBe(0);
    await db.update(mailbox).set({ warmupEnabled: false }).where(inArray(mailbox.id, [ok]));
    // A second request while one is queued keeps the first (a running check is not restarted).
    const first = new Date(noon.getTime() + 1000);
    expect(await requestWarmup([ok], first)).toBe(1);
    expect(await requestWarmup([ok], new Date(noon.getTime() + 2000))).toBe(0);
    expect((await db.select({ at: mailbox.warmupRequestedAt }).from(mailbox).where(eq(mailbox.id, ok)))[0].at).toEqual(first);
    await stopWarmup([ok]);
  });
});
