import { randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { campaignContact, contact, reply, sentMessage } from "@/db/schema";
import { createCampaign, getCampaign, saveSequence } from "@/lib/campaigns";
import { createContact } from "@/lib/contacts";
import { db } from "@/lib/db";
import { connectMailbox } from "@/lib/mailboxes";
import { abPValue, statsRange, statsReport, variantStats } from "@/lib/stats";
import { createMember } from "@/lib/team";
import { signedIn } from "@/test/signed-in";

const tag = () => randomBytes(4).toString("hex");
const valid = async (domains: Iterable<string>) => new Map([...domains].map((d) => [d, true]));
const now = new Date();
const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000);
let actor: string;

beforeAll(async () => {
  const created = await createMember(`stats-actor.${tag()}@db-test.example`, "Actor", "db-test-password-1234");
  if (!created.ok) throw new Error(created.error);
  actor = created.userId;
});

afterAll(async () => {
  await db.$client.end();
});

/** A campaign with an A/B first step, a follow-up and three enrolled contacts; sends and replies are written directly. */
async function scenario() {
  const box = await connectMailbox(
    await signedIn(actor),
    {
      email: `stats.${tag()}@firma-${tag()}.example`,
      provider: "generic",
      password: "p",
      displayName: "Sales",
      smtp: { host: "smtp.example.test", port: 465 },
      imap: { host: "imap.example.test", port: 993 },
      username: "u",
      dailyLimit: 100,
      minIntervalMinutes: 1,
      signature: null,
    },
    async () => ({ smtp: null, imap: null }),
  );
  if (!box.ok) throw new Error(box.error);
  const created = await createCampaign(actor, `Stats ${tag()}`, null);
  if (!created.ok) throw new Error("setup");
  const first = (await getCampaign(created.id))?.steps[0];
  await saveSequence(created.id, [
    {
      id: first?.id,
      delayDays: 0,
      variants: [
        { id: first?.variants[0].id, subject: "A", body: "a" },
        { subject: "B", body: "b" },
      ],
    },
    { delayDays: 3, variants: [{ subject: "", body: "Follow-up" }] },
  ]);
  const steps = (await getCampaign(created.id))?.steps ?? [];
  const [a, b] = steps[0].variants.map((v) => v.id);
  const followUp = steps[1].variants[0].id;

  const people = [];
  for (const name of ["ala", "ola", "ewa"]) {
    const added = await createContact(actor, { email: `${name}.${tag()}@klient-${tag()}.example`, firstName: name }, valid);
    if (!added.ok) throw new Error("setup");
    const [enrolment] = await db.insert(campaignContact).values({ campaignId: created.id, contactId: added.id, mailboxId: box.id }).returning();
    people.push(enrolment);
  }
  const [ala, ola, ewa] = people;
  const send = (who: typeof ala, variantId: string, stepIndex: number, sentAt: Date, status: "sent" | "failed" = "sent", error: string | null = null) =>
    db
      .insert(sentMessage)
      .values({
        campaignContactId: who.id,
        campaignId: created.id,
        contactId: who.contactId,
        mailboxId: box.id,
        variantId,
        stepIndex,
        messageId: `<${randomUUID()}@stats.example>`,
        subject: "s",
        body: "b",
        status,
        error,
        sentAt,
      })
      .returning()
      .then(([row]) => row);
  const toAla = await send(ala, a, 0, daysAgo(2));
  await send(ola, b, 0, daysAgo(2));
  await send(ola, followUp, 1, daysAgo(1));
  await send(ewa, a, 0, daysAgo(1), "failed", "smtp_550");
  await send(ewa, b, 0, daysAgo(1), "failed", "connection_timeout");
  // Outside a 30-day period, inside 90 days.
  await send(ewa, a, 0, daysAgo(40));

  const answer = (who: typeof ala, values: Partial<typeof reply.$inferInsert>) =>
    db.insert(reply).values({
      mailboxId: box.id,
      contactId: who.contactId,
      campaignId: created.id,
      campaignContactId: who.id,
      messageId: `<${randomUUID()}@klient.example>`,
      fromEmail: "x@klient.example",
      kind: "reply",
      receivedAt: daysAgo(0),
      ...values,
    });
  await answer(ala, { sentMessageId: toAla.id, category: "interested" });
  await answer(ala, { sentMessageId: toAla.id, category: "question", receivedAt: new Date(now.getTime() - 60_000) });
  // No thread match: counts for the last message sent to Ola before the reply (the follow-up).
  await answer(ola, { category: "not_now" });
  await answer(ewa, { kind: "auto_reply" });
  await answer(ewa, { kind: "bounce" });
  return { campaignId: created.id, boxId: box.id, variants: { a, b, followUp } };
}

describe("statsReport", () => {
  it("counts sends, replies, bounces, the funnel, timing, people and segments for a scope and period", async () => {
    const s = await scenario();
    const month = await statsReport({ campaignId: s.campaignId }, statsRange({ days: "30" }, now));
    expect(month.totals).toEqual({ sent: 3, contacted: 2, replied: 2, positive: 1, bouncedHard: 2, bouncedSoft: 0, alarming: 1, failed: 1, unsubscribed: 0 });
    // The send 40 days ago falls in the 30 days before.
    expect(month.previous.sent).toBe(1);
    expect(month.funnel).toMatchObject({ enrolled: 3, contacted: 2, replied: 2, positive: 1, meetings: 0, won: 0 });
    expect(month.series).toHaveLength(30);
    expect(month.series.reduce((sum, d) => sum + d.sent, 0)).toBe(3);
    expect(month.series.at(-1)?.replied).toBe(3);
    expect(month.categories).toEqual(expect.arrayContaining([{ category: "interested", total: 1 }, { category: "not_now", total: 1 }]));
    expect(month.heatmap.reduce((sum, h) => sum + h.total, 0)).toBe(3);
    expect(month.medianHours).toBeGreaterThan(0);
    expect(month.campaigns).toEqual([]);
    expect(month.mailboxes).toEqual([expect.objectContaining({ id: s.boxId, sent: 3, replied: 2, bounced: 2 })]);
    expect(month.members).toEqual([expect.objectContaining({ name: "Actor", sent: 3, contacted: 2, replied: 2, positive: 1 })]);
    expect(month.segments.source).toEqual([{ value: "manual", contacted: 2, replied: 2, positive: 1 }]);
    expect(month.variants.map((v) => [v.step, v.position, v.sent, v.replied])).toEqual([
      [0, 0, 1, 1],
      [0, 1, 1, 0],
      [1, 0, 1, 1],
    ]);
    expect(month.alerts).toEqual([]);

    const quarter = await statsReport({ campaignId: s.campaignId }, statsRange({ days: "90" }, now));
    expect(quarter.totals.sent).toBe(4);
    expect(quarter.series.length).toBeLessThan(20);
    const mailboxWeek = await statsReport({ mailboxId: s.boxId }, statsRange({ days: "7" }, now));
    expect(mailboxWeek.totals.sent).toBe(3);
    expect(mailboxWeek.campaigns).toEqual([expect.objectContaining({ id: s.campaignId, sent: 3, replied: 2 })]);
    const everything = await statsReport({}, statsRange({ days: "7" }, now));
    expect(everything.mailboxes.find((m) => m.id === s.boxId)).toMatchObject({ sent: 3, replied: 2, bounced: 2 });
  });
});

describe("statsRange", () => {
  it("takes presets and custom ranges in Warsaw days and falls back to 30 days", () => {
    const at = new Date("2026-12-15T10:00:00Z");
    expect(statsRange({ days: "7" }, at)).toMatchObject({ days: 7, preset: 7, weekly: false });
    expect(statsRange({ days: "custom", from: "2026-12-01", to: "2026-12-10" }, at)).toMatchObject({ days: 10, preset: null, from: new Date("2026-11-30T23:00:00Z"), to: new Date("2026-12-10T23:00:00Z") });
    // The future, reversed or longer than a year: the default.
    for (const bad of [{ from: "2026-12-20", to: "2026-12-21" }, { from: "2026-12-10", to: "2026-12-01" }, { from: "2024-01-01", to: "2026-12-01" }, { from: "2026-13-45", to: "2026-12-01" }, { from: "2026-02-30", to: "2026-03-01" }]) expect(statsRange({ days: "custom", ...bad }, at).preset).toBe(30);
    expect(statsRange({ days: "90" }, at)).toMatchObject({ weekly: true });
  });
});

describe("abPValue", () => {
  it("calls a clear difference significant and a small one not", () => {
    expect(abPValue({ sent: 200, replied: 30 }, { sent: 200, replied: 10 })!).toBeLessThan(0.01);
    expect(abPValue({ sent: 50, replied: 6 }, { sent: 50, replied: 5 })!).toBeGreaterThan(0.5);
    expect(abPValue({ sent: 0, replied: 0 }, { sent: 10, replied: 1 })).toBeNull();
  });
});

describe("variantStats", () => {
  it("credits a contact's first reply to the variant it answered", async () => {
    const s = await scenario();
    const rows = await variantStats(s.campaignId);
    expect(rows.map((r) => [r.step, r.position, r.sent, r.replied])).toEqual([
      [0, 0, 2, 1],
      [0, 1, 1, 0],
      [1, 0, 1, 1],
    ]);
    expect(rows[0].id).toBe(s.variants.a);
    // Deleting the contact removes their numbers with them (erasure).
    // The contact who answered variant A (it went to two contacts, only one replied).
    const [first] = await db.select({ id: reply.contactId }).from(reply).innerJoin(sentMessage, eq(reply.sentMessageId, sentMessage.id)).where(eq(sentMessage.variantId, s.variants.a));
    await db.delete(contact).where(eq(contact.id, first.id));
    expect((await variantStats(s.campaignId))[0]).toMatchObject({ replied: 0 });
  });
});
