import { randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { type AbstractIntlMessages, createTranslator } from "next-intl";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { appSetting, campaign, campaignContact, contact, mailbox, reply, sentMessage } from "@/db/schema";
import { createCampaign, getCampaign, saveAudience, saveSchedule, saveSequence } from "@/lib/campaigns";
import { createContact, createList } from "@/lib/contacts";
import { db } from "@/lib/db";
import { connectMailbox, resumeMailboxes } from "@/lib/mailboxes";
import { autoPaused, guardAfterBounce, rampedLimit } from "@/lib/send-guard";
import { resumePlan } from "@/lib/resume-plan";
import { launchCampaign, resumeCampaign, runSendTick, type Sender } from "@/lib/sending";
import { createMember } from "@/lib/team";
import { type Verifier, verifierError, verifyBeforeSend, verifyPending } from "@/lib/verification";
import { signedIn } from "@/test/signed-in";
import en from "../../messages/en.json";
import pl from "../../messages/pl.json";

const resume = async (id: string) => resumeMailboxes((await resumePlan({ kind: "mailboxes", ids: [id] }))?.seen ?? []);

const tag = () => randomBytes(4).toString("hex");
const valid = async (domains: Iterable<string>) => new Map([...domains].map((d) => [d, true]));
const MIN = 60_000;
let actor: string;

beforeAll(async () => {
  const created = await createMember(`deliverability-actor.${tag()}@db-test.example`, "Actor", "db-test-password-1234");
  if (!created.ok) throw new Error(created.error);
  actor = created.userId;
});

afterAll(async () => {
  await db.$client.end();
});

async function newMailbox() {
  const result = await connectMailbox(
    await signedIn(actor),
    {
      email: `guard.${tag()}@${tag()}.example`,
      provider: "generic",
      password: "p",
      displayName: "Ola",
      smtp: { host: "smtp.example.test", port: 465 },
      imap: { host: "imap.example.test", port: 993 },
      username: "ola",
      dailyLimit: 30,
      minIntervalMinutes: 1,
      signature: null,
    },
    async () => ({ smtp: null, imap: null }),
  );
  if (!result.ok) throw new Error(result.error);
  return result.id;
}

/** A launched one-step campaign for the given contacts (with custom fields), from one new mailbox. */
async function campaignFor(contacts: { email: string; custom?: Record<string, string> }[], schedule: { timeZone: string; windowStart: number; windowEnd: number } = { timeZone: "UTC", windowStart: 0, windowEnd: 1440 }) {
  const list = await createList(actor, `Guard ${tag()}`);
  if (!list.ok) throw new Error("setup");
  for (const c of contacts) await createContact(actor, { email: c.email, custom: c.custom, listIds: [list.id] }, valid);
  const created = await createCampaign(actor, `Guard ${tag()}`, null);
  if (!created.ok) throw new Error("setup");
  const first = (await getCampaign(created.id))?.steps[0];
  await saveSequence(created.id, [{ id: first?.id, delayDays: 0, variants: [{ id: first?.variants[0].id, subject: "Pytanie", body: "Dzień dobry" }] }]);
  const box = await newMailbox();
  await saveAudience(created.id, [list.id], [box]);
  await saveSchedule(created.id, { ...schedule, sendDays: [0, 1, 2, 3, 4, 5, 6], dailyNewLimit: 100, businessDays: false, stopOnCompanyReply: false });
  await launchCampaign(created.id, "pl");
  return { id: created.id, box };
}

describe("sending guard", () => {
  it("pauses a mailbox after three hard bounces in a row, shows it in the banner, and restarts the count on resume", async () => {
    const d = `${tag()}.example`;
    const emails = [0, 1, 2, 3].map((i) => `nobody${i}@${d}`);
    const { box } = await campaignFor(emails.map((email) => ({ email })));
    const bounce: Sender = async (mail) => (emails.includes(mail.to.address) ? { ok: false, kind: "bounce", code: "smtp_550" } : { ok: true });
    for (let i = 1; i <= 4; i++) await runSendTick(bounce, new Date(Date.now() + i * 3 * MIN));

    const [paused] = await db.select({ paused: mailbox.paused, autoPause: mailbox.autoPause }).from(mailbox).where(eq(mailbox.id, box));
    expect(paused.paused).toBe(true);
    expect(paused.autoPause).toMatchObject({ reason: "streak", sent: 3, bounced: 3 });
    // Paused after the third bounce: the fourth contact was never tried.
    expect(await db.select().from(sentMessage).where(eq(sentMessage.mailboxId, box))).toHaveLength(3);
    expect((await autoPaused()).find((p) => p.id === box)).toMatchObject({ kind: "mailbox", pause: { reason: "streak" } });

    // The ticks ran on a clock ahead of real time; resuming happens after those sends.
    await db.update(sentMessage).set({ sentAt: new Date(Date.now() - 60 * MIN) }).where(eq(sentMessage.mailboxId, box));
    await resume(box);
    const [resumed] = await db.select({ autoPause: mailbox.autoPause, guardSince: mailbox.guardSince }).from(mailbox).where(eq(mailbox.id, box));
    expect(resumed.autoPause).toBeNull();
    expect(resumed.guardSince).not.toBeNull();
    // The old bounces no longer count: one more check does not pause it again.
    await guardAfterBounce({ mailboxId: box, campaignId: null });
    expect((await db.select({ paused: mailbox.paused }).from(mailbox).where(eq(mailbox.id, box)))[0].paused).toBe(false);
  });

  it("pauses a campaign when over 5% of its last sends bounced", async () => {
    const d = `${tag()}.example`;
    const { id, box } = await campaignFor(Array.from({ length: 50 }, (_, i) => ({ email: `p${i}@${d}` })));
    const enrolments = await db.select().from(campaignContact).where(eq(campaignContact.campaignId, id));
    const at = Date.now() - 60 * MIN;
    await db.insert(sentMessage).values(
      enrolments.map((e, i) => ({
        campaignContactId: e.id,
        campaignId: id,
        contactId: e.contactId,
        mailboxId: box,
        stepIndex: 0,
        messageId: `<guard-${tag()}@test>`,
        subject: "Pytanie",
        body: "",
        status: i < 3 ? ("failed" as const) : ("sent" as const),
        error: i < 3 ? "smtp_550" : null,
        sentAt: new Date(at + i * MIN),
      })),
    );
    await guardAfterBounce({ mailboxId: null, campaignId: id });
    const [row] = await db.select({ status: campaign.status, autoPause: campaign.autoPause }).from(campaign).where(eq(campaign.id, id));
    expect(row).toMatchObject({ status: "paused", autoPause: { reason: "rate", sent: 50, bounced: 3 } });
    expect(await launchCampaign(id, "pl")).toEqual({ ok: false, error: "changed_meanwhile" });
    const plan = await resumePlan({ kind: "campaign", id });
    expect(await resumeCampaign(id, plan?.seen[0].at ?? null)).toEqual({ ok: true });
    expect((await db.select({ autoPause: campaign.autoPause }).from(campaign).where(eq(campaign.id, id)))[0].autoPause).toBeNull();
  });
});

it("pauses a mailbox whose server took three messages in a row without an answer; an answer starts the count again", async () => {
  const emails = [0, 1, 2, 3, 4, 5, 6].map((i) => `cisza${i}@${tag()}.example`);
  const { box } = await campaignFor(emails.map((email) => ({ email })));
  let answers = [false, false, true, false, false, false];
  const quiet: Sender = async (mail) => (!emails.includes(mail.to.address) || answers.shift() ? { ok: true } : { ok: false, kind: "uncertain", code: "timeout" });
  let at = Date.now();
  const tick = async () => {
    await runSendTick(quiet, new Date((at += 31 * MIN)));
    return (await db.select({ paused: mailbox.paused, autoPause: mailbox.autoPause }).from(mailbox).where(eq(mailbox.id, box)))[0];
  };
  for (let i = 0; i < 5; i++) expect((await tick()).paused, `after ${i + 1}`).toBe(false);
  expect(await tick()).toMatchObject({ paused: true, autoPause: { reason: "silent", sent: 3, bounced: 0 } });
  await tick();
  expect(await db.$count(sentMessage, eq(sentMessage.mailboxId, box))).toBe(6);
  // Resumed by a member: the old ones no longer count.
  await db.update(sentMessage).set({ sentAt: new Date(Date.now() - 60 * MIN) }).where(eq(sentMessage.mailboxId, box));
  await resume(box);
  answers = [false];
  await db.update(mailbox).set({ nextSendAt: null }).where(eq(mailbox.id, box));
  expect((await tick()).paused).toBe(false);
});

it.each([["pl", pl], ["en", en]] as const)("every notice about a pause has its words (%s)", (locale, messages) => {
  const missing: string[] = [];
  const t = createTranslator({ locale, messages: messages as AbstractIntlMessages, onError: (error) => void missing.push(error.message) });
  const values = { name: "a@b.pl", sent: 3, bounced: 1 };
  for (const reason of ["rate", "streak", "silent"]) {
    for (const key of [`guard.mail.${reason}`, `guard.mailbox.${reason}`]) t(key as never, values as never);
    t("guard.banner.mailbox" as never, { ...values, reason } as never);
  }
  for (const key of ["mailbox.subject", "mailbox.body", "silentMailbox.subject", "silentMailbox.body", "campaign.subject", "campaign.body", "next", "silentNext"]) t(`guard.mail.${key}` as never, values as never);
  expect(missing).toEqual([]);
});

it("bounce reports about one contact count once, about several dead addresses of one company each, refusals always", async () => {
  const d = `${tag()}.example`;
  const emails = [0, 1, 2, 3, 4].map((i) => `a${i}@${d}`);
  const { id, box } = await campaignFor(emails.map((email) => ({ email })));
  const people = await db.select({ id: campaignContact.id, contactId: campaignContact.contactId, email: contact.email }).from(campaignContact).innerJoin(contact, eq(contact.id, campaignContact.contactId)).where(eq(campaignContact.campaignId, id));
  let step = 0;
  /** The newest sends go to these, each with a bounce. */
  const bounced = async (to: string[], refused = false) => {
    await resume(box);
    await db.update(mailbox).set({ guardSince: null }).where(eq(mailbox.id, box));
    await db.delete(sentMessage).where(eq(sentMessage.mailboxId, box));
    for (const [i, email] of to.entries()) {
      const person = people.find((p) => p.email === email)!;
      const at = new Date(Date.now() - (60 - i) * MIN);
      const [sent] = await db.insert(sentMessage).values({ campaignContactId: person.id, campaignId: id, contactId: person.contactId, mailboxId: box, stepIndex: step++, messageId: `<rep-${tag()}@test>`, subject: "s", body: "", status: refused ? "failed" : "sent", error: refused ? "smtp_550" : null, sentAt: at }).returning({ id: sentMessage.id });
      if (!refused) await db.insert(reply).values({ mailboxId: box, contactId: person.contactId, sentMessageId: sent.id, messageId: `<b-${tag()}@test>`, fromEmail: "mailer-daemon@x.pl", subject: "s", body: "Delivery status: permanent", kind: "bounce", receivedAt: new Date(at.getTime() + MIN) });
    }
    await guardAfterBounce({ mailboxId: box, campaignId: null });
    return (await db.select({ paused: mailbox.paused }).from(mailbox).where(eq(mailbox.id, box)))[0].paused;
  };
  const [one, other] = emails;
  // One person answers every message with a forged report.
  expect(await bounced([one, one, one])).toBe(false);
  expect(await bounced([one, other, one, other])).toBe(false);
  expect(await bounced(emails)).toBe(true);
  expect(await bounced([one, one, one], true)).toBe(true);
});

describe("ramp", () => {
  it("limits a mailbox that started sending today to 10", async () => {
    const box = await newMailbox();
    const [row] = await db.select().from(mailbox).where(eq(mailbox.id, box));
    expect(await rampedLimit(row, new Date())).toEqual({ limit: 10, day: 1, ramping: true });
  });
});

describe("recipient time zones", () => {
  it("sends inside the window where the recipient is and moves the others to their opening", async () => {
    const d = `${tag()}.example`;
    // Tomorrow 09:30 UTC: 10:30 in Warsaw, 01:30 in California.
    const tomorrow = new Date(Date.now() + 86_400_000);
    const at = new Date(Date.UTC(tomorrow.getUTCFullYear(), tomorrow.getUTCMonth(), tomorrow.getUTCDate(), 9, 30));
    const pl = `ola@pl-${d}`;
    const us = `amy@us-${d}`;
    const { id } = await campaignFor(
      [
        { email: us, custom: { country: "United States", state: "California" } },
        { email: pl, custom: { country: "Polska" } },
      ],
      { timeZone: "Europe/Warsaw", windowStart: 9 * 60, windowEnd: 17 * 60 },
    );
    const sent: string[] = [];
    const record: Sender = async (mail) => (sent.push(mail.to.address), { ok: true });
    // Two ticks: the mailbox sends one message per tick, whichever contact comes first.
    await runSendTick(record, at);
    await runSendTick(record, new Date(at.getTime() + 2 * MIN));
    expect(sent.filter((e) => e.endsWith(d))).toEqual([pl]);
    const [waiting] = await db
      .select({ nextSendAt: campaignContact.nextSendAt })
      .from(campaignContact)
      .innerJoin(contact, eq(contact.id, campaignContact.contactId))
      .where(and(eq(campaignContact.campaignId, id), eq(contact.email, us)));
    // 09:00 in Los Angeles (UTC-8 in winter, UTC-7 in summer).
    expect([17, 16]).toContain(waiting.nextSendAt.getUTCHours());
    expect(waiting.nextSendAt.getUTCMinutes()).toBe(0);
  });
});

describe("address verification", () => {
  it("checks new contacts, marks invalid ones, keeps risky ones sendable and records service problems", async () => {
    const d = `${tag()}.example`;
    const emails = { ok: `ok@${d}`, bad: `bad@${d}`, risky: `any@${d}` };
    for (const email of Object.values(emails)) await createContact(actor, { email }, valid);
    const answers: Record<string, Awaited<ReturnType<Verifier>>> = { [emails.ok]: "ok", [emails.bad]: "invalid", [emails.risky]: "catch_all" };
    const verifier: Verifier = async (email) => answers[email] ?? "ok";
    const summary = await verifyPending(verifier);
    expect(summary?.invalid).toBeGreaterThanOrEqual(1);
    const rows = await db.select({ email: contact.email, status: contact.emailStatus, verification: contact.verification }).from(contact).where(eq(contact.email, emails.bad));
    expect(rows[0]).toEqual({ email: emails.bad, status: "invalid", verification: "invalid" });
    const [risky] = await db.select({ status: contact.emailStatus, verification: contact.verification, verifiedAt: contact.verifiedAt }).from(contact).where(eq(contact.email, emails.risky));
    expect(risky).toMatchObject({ status: "valid", verification: "catch_all" });

    // Checked recently: no new call before sending.
    let calls = 0;
    const counting: Verifier = async () => (calls++, "invalid");
    const [fresh] = await db.select({ id: contact.id, email: contact.email, verifiedAt: contact.verifiedAt }).from(contact).where(eq(contact.email, emails.ok));
    expect(await verifyBeforeSend(fresh, counting)).toBe(true);
    expect(calls).toBe(0);

    // A service problem lets the mail go and is shown in Integrations until a check succeeds.
    const stale = { ...fresh, verifiedAt: null };
    expect(await verifyBeforeSend(stale, async () => ({ error: "no_credits" }))).toBe(true);
    expect((await verifierError())?.error).toBe("no_credits");
    expect(await verifyBeforeSend(stale, async () => "ok")).toBe(true);
    expect(await db.select().from(appSetting).where(eq(appSetting.name, "verifier_error"))).toHaveLength(0);
    expect(await verifyBeforeSend(stale, async () => "disposable")).toBe(false);

    // The address was changed while the old one was checked: the answer is not about the new one.
    const fixed = `poprawiony@${d}`;
    await db.update(contact).set({ email: fixed, emailStatus: "valid", verification: null, verifiedAt: null }).where(eq(contact.id, fresh.id));
    expect(await verifyBeforeSend(stale, async () => "invalid")).toBe(false);
    expect((await db.select({ status: contact.emailStatus, verification: contact.verification }).from(contact).where(eq(contact.id, fresh.id)))[0]).toEqual({ status: "valid", verification: null });
  });
});
