import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { appConnection, campaignContact, campaignMailbox, contact, externalRef, mailbox, oceanProposal, sentMessage, suppression, unsubscribeLink } from "@/db/schema";
import { deleteCampaign, createCampaign, getCampaign, saveAudience, saveSchedule, saveSequence } from "@/lib/campaigns";
import { addSuppressions, addToList, createContact, createList, deleteContacts } from "@/lib/contacts";
import { leadDetails } from "@/lib/crm";
import { db } from "@/lib/db";
import { purgeProposals } from "@/lib/decisions";
import { addressHash, keepAway } from "@/lib/erased-address";
import { connectMailbox, pauseMailboxes, readsReplies, resumeMailboxes } from "@/lib/mailboxes";
import { resumePlan } from "@/lib/resume-plan";
import { campaignStats, describeUnsubscribe, launchCampaign, type OutgoingMail, pauseCampaign, resumeCampaign, runSendTick as sendTick, type Sender, sendTest, sentTodayByMailbox, unsubscribe, usedToday } from "@/lib/sending";
import { firstSends } from "@/lib/send-guard";
import { createMember } from "@/lib/team";
import { unsubscribeToken } from "@/lib/unsubscribe-token";
import { signedIn } from "@/test/signed-in";

// Asked over the network between the first look at the blocklist and the send.
const verifying = vi.hoisted(() => ({ during: null as ((email: string) => Promise<unknown>) | null }));
vi.mock("@/lib/verification", async (original) => ({ ...(await original<object>()), verifyBeforeSend: async (person: { email: string }) => (await verifying.during?.(person.email), true) }));

const tag = () => randomBytes(4).toString("hex");
const valid = async (domains: Iterable<string>) => new Map([...domains].map((d) => [d, true]));
const works = async () => ({ smtp: null, imap: null });
const MIN = 60_000;
/** A tick at a time of our own, with all answers read just before it (`reminders.db.test.ts` has the other cases). */
async function runSendTick(sender: Sender, at: Date) {
  await db.update(mailbox).set({ repliesReadAt: at });
  return sendTick(sender, at);
}
const DAY = 24 * 60 * MIN;
let actor: string;

beforeAll(async () => {
  const created = await createMember(`sending-actor.${tag()}@db-test.example`, "Actor", "db-test-password-1234");
  if (!created.ok) throw new Error(created.error);
  actor = created.userId;
});

afterAll(async () => {
  await db.$client.end();
});

/** Records outgoing mail; addresses in the rules fail the way an SMTP server would. */
function fakeSender(rules: { bounce?: string[]; auth?: string[]; sender?: string[]; contact?: string[]; uncertain?: string[]; throws?: string[]; delayMs?: number } = {}) {
  const sent: OutgoingMail[] = [];
  const sender: Sender = async (mail) => {
    if (rules.delayMs) await new Promise((r) => setTimeout(r, rules.delayMs));
    if (rules.auth?.includes(mail.to.address)) return { ok: false, kind: "auth", code: "wrong_password" };
    if (rules.throws?.includes(mail.to.address)) throw new Error("composer failed");
    if (rules.sender?.includes(mail.to.address)) return { ok: false, kind: "sender", code: "smtp_550" };
    if (rules.contact?.includes(mail.to.address)) return { ok: false, kind: "contact", code: "smtp_554" };
    if (rules.bounce?.includes(mail.to.address)) return { ok: false, kind: "bounce", code: "smtp_550" };
    sent.push(mail);
    if (rules.uncertain?.includes(mail.to.address)) return { ok: false, kind: "uncertain", code: "timeout" };
    return { ok: true };
  };
  return { sent, sender };
}

async function newMailbox() {
  const result = await connectMailbox(
    await signedIn(actor),
    {
      email: `sender.${tag()}@${tag()}.example`,
      provider: "generic",
      password: "p",
      displayName: "Ola Sprzedaż",
      smtp: { host: "smtp.example.test", port: 465 },
      imap: { host: "imap.example.test", port: 993 },
      username: "ola",
      dailyLimit: 30,
      minIntervalMinutes: 5,
      signature: "Ola",
    },
    works,
  );
  if (!result.ok) throw new Error(result.error);
  return result.id;
}

/** A ready campaign: 2 steps (follow-up after 2 days), its own list and mailboxes, window always open. */
async function setup(contacts: number, opts: { dailyNewLimit?: number; mailboxes?: number } = {}) {
  const d = `${tag()}.example`;
  const list = await createList(actor, `Send ${tag()}`);
  if (!list.ok) throw new Error(list.error);
  const emails: string[] = [];
  for (let i = 0; i < contacts; i++) {
    const created = await createContact(actor, { email: `c${i}@${d}`, firstName: `Osoba${i}`, listIds: [list.id] }, valid);
    if (!created.ok) throw new Error("setup");
    emails.push(`c${i}@${d}`);
  }
  const created = await createCampaign(actor, `Wysyłka ${tag()}`, null);
  if (!created.ok) throw new Error(created.error);
  const id = created.id;
  const first = (await getCampaign(id))?.steps[0];
  await saveSequence(id, [
    { id: first?.id, delayDays: 0, variants: [{ id: first?.variants[0].id, subject: "Pytanie", body: "Dzień dobry {{firstName}}" }] },
    { delayDays: 2, variants: [{ subject: "", body: "Follow-up" }] },
  ]);
  const boxes = [];
  for (let i = 0; i < (opts.mailboxes ?? 2); i++) boxes.push(await newMailbox());
  await saveAudience(id, [list.id], boxes);
  await saveSchedule(id, { timeZone: "UTC", sendDays: [0, 1, 2, 3, 4, 5, 6], windowStart: 0, windowEnd: 1440, dailyNewLimit: opts.dailyNewLimit ?? 50, businessDays: false, stopOnCompanyReply: false });
  return { id, listId: list.id, emails, boxes, domain: d };
}

const ours = (sent: OutgoingMail[], emails: string[]) => sent.filter((m) => emails.includes(m.to.address));

describe("launch", () => {
  it("refuses a campaign that is not ready and enrols the audience of a ready one", async () => {
    const draft = await createCampaign(actor, `Pusta ${tag()}`, null);
    if (!draft.ok) throw new Error("setup");
    expect(await launchCampaign(draft.id, "pl")).toEqual({ ok: false, error: "not_ready" });
    const { id } = await setup(3);
    expect(await launchCampaign(id, "pl")).toEqual({ ok: true });
    expect((await campaignStats(id)).enrolled).toBe(3);
  });
});

// Each tick also serves campaigns left active by other test files in the same database.
describe("runSendTick", { timeout: 30_000 }, () => {
  it("rotates mailboxes, respects gaps and the daily new-contact limit, and threads follow-ups", async () => {
    const { id, emails, boxes } = await setup(3, { dailyNewLimit: 2 });
    await launchCampaign(id, "pl");
    const { sent, sender } = fakeSender();
    const t0 = new Date(Date.now() + MIN);

    await runSendTick(sender, t0);
    const firstRound = ours(sent, emails);
    expect(firstRound).toHaveLength(2);
    expect(new Set(firstRound.map((m) => m.from.address)).size).toBe(2);
    expect(firstRound[0].message.subject).toBe("Pytanie");
    expect(firstRound[0].message.text).toMatch(/^Dzień dobry Osoba\d\n\nOla\n\nJeśli nie chcesz[\s\S]*kliknij:\nhttps?:[^\n]*\/u\/[\w-]+\.[\w-]+\n$/);
    expect(firstRound[0].message.headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");

    await runSendTick(sender, new Date(t0.getTime() + MIN));
    expect(ours(sent, emails)).toHaveLength(2);
    await runSendTick(sender, new Date(t0.getTime() + 10 * MIN));
    expect(ours(sent, emails)).toHaveLength(2);

    // Two days later: follow-ups first, from the same mailbox, in the same thread.
    await runSendTick(sender, new Date(t0.getTime() + 2 * DAY + MIN));
    const followUps = ours(sent, emails).slice(2);
    expect(followUps).toHaveLength(2);
    for (const f of followUps) {
      const original = firstRound.find((m) => m.to.address === f.to.address);
      expect(f.from.address).toBe(original?.from.address);
      expect(f.message.subject).toBe("Re: Pytanie");
      expect(f.message.headers["In-Reply-To"]).toBe(original?.message.messageId);
    }
    await runSendTick(sender, new Date(t0.getTime() + 2 * DAY + 10 * MIN));
    expect(ours(sent, emails).map((m) => m.to.address)).toContain(emails.find((e) => !firstRound.some((m) => m.to.address === e)));

    const stats = await campaignStats(id, new Date(t0.getTime() + 2 * DAY + 10 * MIN));
    expect(stats).toMatchObject({ enrolled: 3, finished: 2, active: 1, sent: 5 });
    expect((await sentTodayByMailbox(new Date(t0.getTime() + 2 * DAY + 10 * MIN))).get(boxes[0])).toBeGreaterThan(0);
  });

  it("sends a step at most once: without an answer it counts as sent, shows as unconfirmed and the next step follows", async () => {
    const { id, emails, boxes } = await setup(1, { mailboxes: 1 });
    await launchCampaign(id, "pl");
    const { sent, sender } = fakeSender({ uncertain: emails });
    const t0 = new Date(Date.now() + MIN);
    for (const later of [0, 10 * MIN, 40 * MIN, 120 * MIN]) await runSendTick(sender, new Date(t0.getTime() + later));
    expect(ours(sent, emails)).toHaveLength(1);
    const [row] = await db.select().from(sentMessage).where(eq(sentMessage.campaignId, id));
    expect(row).toMatchObject({ status: "sent", error: "unconfirmed" });
    expect((await sentTodayByMailbox(row.sentAt)).get(boxes[0])).toBe(1);
    expect((await leadDetails(row.contactId))?.timeline).toMatchObject([{ kind: "sent", unconfirmed: true }]);
    await runSendTick(sender, new Date(t0.getTime() + 3 * DAY));
    expect(ours(sent, emails).map((m) => m.message.subject)).toEqual(["Pytanie", "Re: Pytanie"]);
  });

  it("nobody who unsubscribed, was erased or blocked while the mail was prepared gets it", async () => {
    const { id, emails } = await setup(3, { mailboxes: 3 });
    await launchCampaign(id, "pl");
    const { sent, sender } = fakeSender();
    const one = async (email: string) => (await db.select().from(contact).where(eq(contact.email, email)))[0];
    verifying.during = async (email) => {
      const person = await one(email);
      if (email === emails[0]) await db.insert(suppression).values({ kind: "email", value: email });
      else if (email === emails[1]) await deleteContacts(actor, [person.id], false);
      else if (email === emails[2]) await db.update(campaignContact).set({ status: "stopped", stopReason: "replied" }).where(eq(campaignContact.contactId, person.id));
    };
    try {
      await runSendTick(sender, new Date(Date.now() + MIN));
    } finally {
      verifying.during = null;
    }
    await runSendTick(sender, new Date(Date.now() + 30 * MIN));
    expect(ours(sent, emails)).toEqual([]);
    expect(await db.select().from(sentMessage).where(eq(sentMessage.campaignId, id))).toEqual([]);
  });

  it("an old link used while the mail to the same person, added again, is prepared", async () => {
    const { id, emails } = await setup(1, { mailboxes: 1 });
    await launchCampaign(id, "pl");
    const { sent, sender } = fakeSender();
    verifying.during = async (email) => {
      if (email === emails[0]) await keepAway([{ hash: addressHash(email), unsubscribed: true }]);
    };
    try {
      await runSendTick(sender, new Date(Date.now() + MIN));
    } finally {
      verifying.during = null;
    }
    expect(ours(sent, emails)).toEqual([]);
  });

  it("an opt-out by the link stays the person's own when a member had blocked them before", async () => {
    const { id, emails } = await setup(1, { mailboxes: 1 });
    await launchCampaign(id, "pl");
    const { sent, sender } = fakeSender();
    await runSendTick(sender, new Date(Date.now() + MIN));
    await addSuppressions(actor, [{ kind: "email", value: emails[0] }]);
    const token = /\/u\/(\S+)/.exec(ours(sent, emails)[0].message.text)?.[1] as string;
    expect(await unsubscribe(token)).toEqual({ ok: true });
    expect(await db.select({ by: suppression.createdById, origin: suppression.originKind }).from(suppression).where(eq(suppression.value, emails[0]))).toEqual([{ by: null, origin: null }]);
  });

  it("somebody another app deleted gets nothing while a member has not decided", async () => {
    const { id, emails } = await setup(1, { mailboxes: 1 });
    await launchCampaign(id, "pl");
    const [person] = await db.select().from(contact).where(eq(contact.email, emails[0]));
    const [asked] = await db.insert(oceanProposal).values({ source: "connection", sourceId: randomUUID(), sourceName: "ADTsunami", kind: "erasure", subjectType: "contact", subjectId: person.id, params: {}, expiresAt: new Date(Date.now() + DAY) }).returning();
    const { sent, sender } = fakeSender();
    for (const state of ["pending", "expired"] as const) {
      await db.update(oceanProposal).set({ state }).where(eq(oceanProposal.id, asked.id));
      await runSendTick(sender, new Date(Date.now() + MIN));
      expect(ours(sent, emails), state).toEqual([]);
    }
    // A year later the question still stands, and can be answered.
    await db.update(oceanProposal).set({ expiresAt: new Date(Date.now() - 200 * DAY) }).where(eq(oceanProposal.id, asked.id));
    await purgeProposals();
    expect(await db.$count(oceanProposal, eq(oceanProposal.id, asked.id))).toBe(1);
    await db.update(oceanProposal).set({ state: "rejected" }).where(eq(oceanProposal.id, asked.id));
    await runSendTick(sender, new Date(Date.now() + 2 * MIN));
    expect(ours(sent, emails)).toHaveLength(1);
  });

  it("somebody known only as a newsletter's subscriber gets nothing, also when a campaign had them already", async () => {
    const { id, emails } = await setup(1, { mailboxes: 1 });
    await launchCampaign(id, "pl");
    await db.update(contact).set({ newsletterOnly: true }).where(eq(contact.email, emails[0]));
    const { sent, sender } = fakeSender();
    await runSendTick(sender, new Date(Date.now() + MIN));
    expect(ours(sent, emails)).toEqual([]);
    await db.update(contact).set({ newsletterOnly: false }).where(eq(contact.email, emails[0]));
    await runSendTick(sender, new Date(Date.now() + 2 * MIN));
    expect(ours(sent, emails)).toHaveLength(1);
  });

  it("a campaign that has sent stays, so that a later request to unsubscribe is recognised", async () => {
    const { id, emails } = await setup(1, { mailboxes: 1 });
    await launchCampaign(id, "pl");
    await runSendTick(fakeSender({ contact: emails }).sender, new Date(Date.now() + MIN));
    // Nothing went out: it may go.
    const other = await setup(1, { mailboxes: 1 });
    expect(await deleteCampaign(id)).toEqual({ ok: true });
    await launchCampaign(other.id, "pl");
    await runSendTick(fakeSender().sender, new Date(Date.now() + MIN));
    expect(await deleteCampaign(other.id)).toEqual({ ok: false, error: "campaign_sent" });
    expect(await deleteCampaign(id)).toEqual({ ok: false, error: "not_found" });
    expect((await campaignStats(other.id)).sent).toBe(1);
  });

  it("a link in delivered mail still works after the person was erased, for good", async () => {
    const { id, emails, boxes, listId } = await setup(1, { mailboxes: 1 });
    await launchCampaign(id, "pl");
    const { sent, sender } = fakeSender();
    await runSendTick(sender, new Date(Date.now() + MIN));
    const token = /\/u\/([\w.-]+)/.exec(ours(sent, emails)[0].message.text)?.[1] as string;
    const [person] = await db.select().from(contact).where(eq(contact.email, emails[0]));
    await deleteContacts(actor, [person.id], false);
    // Nothing of the address is left in the clear.
    expect(JSON.stringify(await db.select().from(unsubscribeLink))).not.toContain(emails[0]);
    expect(await describeUnsubscribe(token)).toEqual({ email: null });
    for (let i = 0; i < 2; i++) expect(await unsubscribe(token)).toEqual({ ok: true });
    // The same answer for a link we made whose row is gone; another for one we did not make.
    expect(await unsubscribe(unsubscribeToken(randomUUID()))).toEqual({ ok: true });
    expect(await unsubscribe(`${token}x`)).toEqual({ ok: false, error: "invalid_link" });
    expect(await createContact(actor, { email: emails[0] }, valid)).toEqual({ ok: false, error: "erased_before" });
    // Added again on purpose: the opt-out they gave meanwhile goes with them.
    const again = await createContact(actor, { email: emails[0], listIds: [listId] }, valid, undefined, true);
    expect(again).toMatchObject({ ok: true });
    expect(await db.select({ v: suppression.value }).from(suppression).where(eq(suppression.value, emails[0]))).toHaveLength(1);
    await runSendTick(sender, new Date(Date.now() + 2 * DAY));
    expect(ours(sent, emails)).toHaveLength(1);
    expect(boxes).toHaveLength(1);
  });

  it("enrols contacts added later, and stops on unsubscribe, bounce and pause", async () => {
    const { id, listId, emails, domain } = await setup(2, { mailboxes: 3 });
    await launchCampaign(id, "pl");
    const late = await createContact(actor, { email: `late@${domain}` }, valid);
    if (!late.ok) throw new Error("setup");
    await addToList(listId, [late.id]);
    const { sent, sender } = fakeSender({ bounce: [emails[1]] });
    const t0 = new Date(Date.now() + MIN);
    await runSendTick(sender, t0);
    const all = [...emails, `late@${domain}`];
    expect(ours(sent, all).map((m) => m.to.address).sort()).toEqual([emails[0], `late@${domain}`].sort());

    const [bounced] = await db.select().from(contact).where(eq(contact.email, emails[1]));
    expect(bounced.emailStatus).toBe("invalid");
    const [failedRecord] = await db.select().from(sentMessage).where(and(eq(sentMessage.contactId, bounced.id), eq(sentMessage.status, "failed")));
    expect(failedRecord.error).toBe("smtp_550");

    const [link] = await db.select().from(unsubscribeLink).where(eq(unsubscribeLink.contactId, late.id));
    const token = unsubscribeToken(link.id);
    expect(await describeUnsubscribe(token)).toEqual({ email: `l***@${domain}` });
    expect(await unsubscribe(`${token}x`)).toEqual({ ok: false, error: "invalid_link" });
    expect(await unsubscribe(token)).toEqual({ ok: true });
    expect(await unsubscribe(token)).toEqual({ ok: true });
    expect(await db.select().from(suppression).where(eq(suppression.value, `late@${domain}`))).toHaveLength(1);

    await runSendTick(sender, new Date(t0.getTime() + 2 * DAY + MIN));
    expect(ours(sent, all).filter((m) => m.message.subject === "Re: Pytanie").map((m) => m.to.address)).toEqual([emails[0]]);
    expect((await campaignStats(id)).stopped).toEqual({ bounced: 1, unsubscribed: 1 });

    await pauseCampaign(id);
    const before = ours(sent, all).length;
    await runSendTick(sender, new Date(t0.getTime() + 4 * DAY));
    expect(ours(sent, all)).toHaveLength(before);
  });

  it("resumes only the pause that was seen, and says who waits and from when", async () => {
    const { id, listId, domain } = await setup(2, { mailboxes: 1 });
    expect(await pauseCampaign(id)).toEqual({ ok: false, error: "not_found" });
    await launchCampaign(id, "pl");
    await pauseCampaign(id);
    await createContact(actor, { email: `later@${domain}`, listIds: [listId] }, valid);
    const plan = await resumePlan({ kind: "campaign", id });
    // Two enrolled, one added during the pause; the window is open.
    expect(plan).toMatchObject({ people: 3, from: null, seen: [{ id }] });
    // A window that opens tomorrow at 9 at the earliest.
    const now = new Date("2026-12-28T20:00:00Z");
    await saveSchedule(id, { timeZone: "UTC", sendDays: [0, 1, 2, 3, 4, 5, 6], windowStart: 540, windowEnd: 1020, dailyNewLimit: 50, businessDays: false, stopOnCompanyReply: false });
    expect((await resumePlan({ kind: "campaign", id }, now))?.from).toEqual(new Date("2026-12-29T09:00:00Z"));
    // Where somebody lives it is morning sooner.
    await db.update(contact).set({ customFields: { country: "Japan" } }).where(eq(contact.email, `later@${domain}`));
    expect((await resumePlan({ kind: "campaign", id }, now))?.from).toEqual(new Date("2026-12-29T00:00:00Z"));
    await new Promise((done) => setTimeout(done, 5));
    // Paused again in another tab while the question is open.
    expect(await pauseCampaign(id)).toEqual({ ok: true });
    const changed = { ok: false, error: "changed_meanwhile" };
    expect(await resumeCampaign(id, plan?.seen[0].at ?? null)).toEqual(changed);
    expect(await resumeCampaign(id, null)).toEqual(changed);
    const seen = (await resumePlan({ kind: "campaign", id }))?.seen[0].at ?? null;
    expect(await Promise.all([resumeCampaign(id, seen), resumeCampaign(id, seen)])).toEqual(expect.arrayContaining([{ ok: true }, changed]));
    expect(await resumePlan({ kind: "campaign", id })).toBeNull();
    expect(await launchCampaign(id, "pl")).toEqual(changed);
  });

  it.each(["campaign", "mailbox"])("a pause of the %s while a message is being made stops that message, which goes out after the resume", async (what) => {
    const { id, emails, boxes } = await setup(1, { mailboxes: 1 });
    await launchCampaign(id, "pl");
    const [person] = await db.select({ id: contact.id }).from(contact).where(eq(contact.email, emails[0]));
    const { sent, sender } = fakeSender();
    const at = new Date(Date.now() + MIN);
    let tick: Promise<unknown> = Promise.resolve();
    // The message needs its unsubscribe link, and somebody else is just adding the same one: it waits there.
    await db
      .transaction(async (tx) => {
        await tx.insert(unsubscribeLink).values({ contactId: person.id, email: emails[0] });
        tick = runSendTick(sender, at);
        await vi.waitFor(async () => expect(await db.$count(sentMessage, eq(sentMessage.campaignId, id))).toBe(1), 5_000);
        await (what === "campaign" ? pauseCampaign(id) : pauseMailboxes(boxes));
        tx.rollback();
      })
      .catch(() => {});
    await tick;
    expect(ours(sent, emails)).toEqual([]);
    const seen = (await resumePlan(what === "campaign" ? { kind: "campaign", id } : { kind: "mailboxes", ids: boxes }))?.seen ?? [];
    expect(await (what === "campaign" ? resumeCampaign(id, seen[0].at) : resumeMailboxes(seen))).toEqual({ ok: true });
    await runSendTick(sender, new Date(at.getTime() + MIN));
    expect(ours(sent, emails)).toHaveLength(1);
  });

  it("writes to nobody whose deal in Hydrophone is open, also when their enrolment was still running", async () => {
    const { id, emails } = await setup(2);
    await launchCampaign(id, "pl");
    const [person] = await db.select({ id: contact.id }).from(contact).where(eq(contact.email, emails[0]));
    const connectionId = randomUUID();
    await db.insert(appConnection).values({ id: connectionId, app: "hydrophone", baseUrl: "https://crm.example.com", state: "active", secretIn: "x", secretOut: "x", activatedAt: new Date() });
    try {
      // The link appeared between the enrolment and the send.
      await db.insert(externalRef).values({ connectionId, remoteType: "deal", remoteId: "d1", localType: "contact", localId: person.id });
      const { sent, sender } = fakeSender();
      await runSendTick(sender, new Date(Date.now() + MIN));
      expect(ours(sent, emails).map((m) => m.to.address)).toEqual([emails[1]]);
      expect((await campaignStats(id)).stopped).toEqual({ crm: 1 });
    } finally {
      await db.delete(externalRef).where(eq(externalRef.connectionId, connectionId));
      await db.delete(appConnection).where(eq(appConnection.id, connectionId));
    }
  });

  it("sends each step once even when two ticks run at the same time", async () => {
    const { id, emails } = await setup(2, { mailboxes: 2 });
    await launchCampaign(id, "pl");
    const { sent, sender } = fakeSender({ delayMs: 200 });
    const t0 = new Date(Date.now() + MIN);
    await Promise.all([runSendTick(sender, t0), runSendTick(sender, t0), runSendTick(sender, t0)]);
    expect(ours(sent, emails).map((m) => m.to.address).sort()).toEqual([...emails].sort());
  });

  it("goes on from another mailbox when the campaign no longer uses the one that began", async () => {
    const { id, emails, boxes } = await setup(1);
    await launchCampaign(id, "pl");
    const { sent, sender } = fakeSender();
    await runSendTick(sender, new Date(Date.now() + MIN));
    const [first] = ours(sent, emails);
    const [began] = await db.select({ id: mailbox.id }).from(mailbox).where(and(inArray(mailbox.id, boxes), eq(mailbox.email, first.from.address)));
    // As after the mailbox was removed and connected again: the enrolment is its own, the campaign does not list it.
    await db.delete(campaignMailbox).where(and(eq(campaignMailbox.campaignId, id), eq(campaignMailbox.mailboxId, began.id)));
    await runSendTick(sender, new Date(Date.now() + 2 * DAY + 5 * MIN));
    const [, second] = ours(sent, emails);
    expect(second.from.address).not.toBe(first.from.address);
    expect(second.message.headers["In-Reply-To"]).toBe(first.message.messageId);
  });

  it("counts a test in the mailbox's day, not in its ramp, and only when it went out", async () => {
    const { id, emails, boxes } = await setup(1, { mailboxes: 1 });
    const [person] = await db.select().from(contact).where(eq(contact.email, emails[0]));
    const to = `member.${tag()}@example.com`;
    const input = { campaignId: id, contactId: person.id, mailboxId: boxes[0], stepIndex: 0, variantIndex: 0, to };
    expect(await sendTest(input, fakeSender({ contact: [to] }).sender)).toMatchObject({ ok: false });
    expect(await usedToday(boxes[0], new Date())).toBe(0);
    expect(await sendTest(input, fakeSender().sender)).toEqual({ ok: true });
    expect(await usedToday(boxes[0], new Date())).toBe(1);
    expect((await sentTodayByMailbox()).get(boxes[0])).toBe(1);
    expect((await firstSends(boxes[0])).size).toBe(0);
    // Nobody answers a test, so the mailbox is not read for it.
    expect((await db.select({ reads: readsReplies }).from(mailbox).where(eq(mailbox.id, boxes[0])))[0].reads).toBe(false);
  });

  it("spends the daily new-contact budget across mailboxes within one tick", async () => {
    const { id, emails } = await setup(3, { mailboxes: 3, dailyNewLimit: 1 });
    await launchCampaign(id, "pl");
    const { sent, sender } = fakeSender();
    await runSendTick(sender, new Date(Date.now() + MIN));
    expect(ours(sent, emails)).toHaveLength(1);
  });

  it("blames the mailbox, not the contact, when the server refuses the sender", async () => {
    const { id, emails, boxes } = await setup(1, { mailboxes: 1 });
    await launchCampaign(id, "pl");
    const { sender } = fakeSender({ sender: emails });
    await runSendTick(sender, new Date(Date.now() + MIN));
    const [box] = await db.select().from(mailbox).where(eq(mailbox.id, boxes[0]));
    expect(box).toMatchObject({ status: "connection_failed", statusDetail: "smtp_sender_refused" });
    const [person] = await db.select().from(contact).where(eq(contact.email, emails[0]));
    expect(person.emailStatus).toBe("valid");
    expect((await campaignStats(id)).active).toBe(1);
  });

  it("retries a message the server refused without disabling the mailbox", async () => {
    const { id, emails, boxes } = await setup(1, { mailboxes: 1 });
    await launchCampaign(id, "pl");
    await runSendTick(fakeSender({ contact: emails }).sender, new Date(Date.now() + MIN));
    const [box] = await db.select().from(mailbox).where(eq(mailbox.id, boxes[0]));
    expect(box.status).toBe("ok");
    const [person] = await db.select().from(contact).where(eq(contact.email, emails[0]));
    const [failed] = await db.select().from(sentMessage).where(eq(sentMessage.contactId, person.id));
    expect(failed).toMatchObject({ status: "failed", error: "smtp_554" });
    expect((await campaignStats(id)).active).toBe(1);
  });

  it("does not count a step as sent when sending crashed before the server got it", async () => {
    const { id, emails, boxes } = await setup(1, { mailboxes: 1 });
    await launchCampaign(id, "pl");
    const t0 = new Date(Date.now() + MIN);
    await runSendTick(fakeSender({ throws: emails }).sender, t0);
    const { sent, sender } = fakeSender();
    await db.update(mailbox).set({ nextSendAt: null }).where(eq(mailbox.id, boxes[0]));
    await runSendTick(sender, new Date(t0.getTime() + MIN));
    expect(ours(sent, emails).map((m) => m.message.subject)).toEqual(["Pytanie"]);
    expect((await campaignStats(id)).sent).toBe(1);
  });

  it("goes on after a crash in the middle of a send: the step may have gone out, the next one waits its days and joins the thread", async () => {
    const { id, emails, boxes } = await setup(1, { mailboxes: 1 });
    await launchCampaign(id, "pl");
    const t0 = new Date(Date.now() + MIN);
    await runSendTick(fakeSender().sender, t0);
    // As a crash left it: reserved with the real Message-ID, the enrolment not moved on.
    const [row] = await db.update(sentMessage).set({ status: "sending" }).where(eq(sentMessage.campaignId, id)).returning();
    await db.update(campaignContact).set({ nextStep: 0, nextSendAt: t0, status: "active", threadMessageId: null, threadSubject: null }).where(eq(campaignContact.campaignId, id));
    await db.update(mailbox).set({ nextSendAt: null }).where(eq(mailbox.id, boxes[0]));
    const { sent, sender } = fakeSender();
    for (const later of [15, 40]) await runSendTick(sender, new Date(t0.getTime() + later * MIN));
    expect(ours(sent, emails)).toEqual([]);
    expect((await db.select().from(sentMessage).where(eq(sentMessage.id, row.id)))[0]).toMatchObject({ status: "sent", error: "unconfirmed" });
    await runSendTick(sender, new Date(t0.getTime() + 3 * DAY));
    expect(ours(sent, emails).map((m) => [m.message.subject, m.message.headers["In-Reply-To"]])).toEqual([["Re: Pytanie", row.messageId]]);
  });

  it("marks a mailbox that fails to log in and sends nothing outside the window", async () => {
    const { id, emails, boxes } = await setup(1, { mailboxes: 1 });
    await saveSchedule(id, { timeZone: "UTC", sendDays: [1, 2, 3, 4, 5], windowStart: 540, windowEnd: 600, dailyNewLimit: 50, businessDays: false, stopOnCompanyReply: false });
    await launchCampaign(id, "en");
    const { sent, sender } = fakeSender({ auth: emails });
    await runSendTick(sender, new Date("2030-01-05T09:30:00Z")); // Saturday
    const [box] = await db.select().from(mailbox).where(eq(mailbox.id, boxes[0]));
    expect(box.status).toBe("ok");
    await runSendTick(sender, new Date("2030-01-07T09:30:00Z")); // Monday, inside the window
    const [after] = await db.select().from(mailbox).where(eq(mailbox.id, boxes[0]));
    expect(after).toMatchObject({ status: "auth_failed", statusDetail: "smtp_wrong_password" });
    expect(ours(sent, emails)).toEqual([]);
    expect((await campaignStats(id)).active).toBe(1);
  });
});
