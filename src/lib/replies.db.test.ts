import { randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import MailComposer from "nodemailer/lib/mail-composer";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { campaignContact, contact, reply, sentMessage, suppression } from "@/db/schema";
import { createCampaign, getCampaign, saveAudience, saveSchedule, saveSequence } from "@/lib/campaigns";
import { addSuppressions, createContact, createList } from "@/lib/contacts";
import { db } from "@/lib/db";
import type { InboxHeaders } from "@/lib/mail-connection";
import { connectMailbox } from "@/lib/mailboxes";
import { type Classifier, classifyPending, type Fetcher, getConversation, listLeads, listReplies, pollMailbox, setReplyCategory, unhandledCount } from "@/lib/replies";
import { launchCampaign, runSendTick, type Sender } from "@/lib/sending";
import { createMember } from "@/lib/team";

const tag = () => randomBytes(4).toString("hex");
const valid = async (domains: Iterable<string>) => new Map([...domains].map((d) => [d, true]));
let actor: string;

beforeAll(async () => {
  const created = await createMember(`replies-actor.${tag()}@db-test.example`, "Actor", "db-test-password-1234");
  if (!created.ok) throw new Error(created.error);
  actor = created.userId;
});

afterAll(async () => {
  await db.$client.end();
});

const raw = (options: ConstructorParameters<typeof MailComposer>[0]) => new MailComposer(options).compile().build();

/** Serves the given messages after the cursor, honouring the filter the way the IMAP fetcher does. */
function fakeInbox(messages: { from: string; source: Buffer; ids?: string[] }[]) {
  const asked: InboxHeaders[] = [];
  const fetcher: Fetcher = async (_box, cursor, filter, handlers) => {
    for (const [i, m] of messages.entries()) {
      const uid = i + 1;
      if (uid <= (cursor.lastUid ?? 0)) continue;
      const headers = { from: m.from, messageIds: m.ids ?? [] };
      asked.push(headers);
      const limit = filter(headers);
      if (limit > 0) await handlers.message({ uid, uidValidity: "1", source: m.source.subarray(0, limit), receivedAt: new Date(Date.now() + 60 * 60_000), truncated: false });
      await handlers.progress("1", uid);
    }
  };
  return { fetcher, asked };
}

/** A campaign whose first step has been sent to every contact from one mailbox. */
async function sentCampaign(contacts: string[], stopOnCompanyReply = false) {
  const list = await createList(actor, `Rep ${tag()}`);
  if (!list.ok) throw new Error("setup");
  for (const email of contacts) await createContact(actor, { email, firstName: "Ola", listIds: [list.id] }, valid);
  const box = await connectMailbox(
    actor,
    {
      email: `sales.${tag()}@firma-${tag()}.example`,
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
  const created = await createCampaign(actor, `Odp ${tag()}`, null);
  if (!created.ok) throw new Error("setup");
  const first = (await getCampaign(created.id))?.steps[0];
  await saveSequence(created.id, [
    { id: first?.id, delayDays: 0, variants: [{ id: first?.variants[0].id, subject: "Pytanie", body: "Dzień dobry" }] },
    { delayDays: 3, variants: [{ subject: "", body: "Follow-up" }] },
  ]);
  await saveAudience(created.id, [list.id], [box.id]);
  await saveSchedule(created.id, { timeZone: "UTC", sendDays: [0, 1, 2, 3, 4, 5, 6], windowStart: 0, windowEnd: 1440, dailyNewLimit: 100, businessDays: false, stopOnCompanyReply });
  await launchCampaign(created.id, "pl");
  const ok: Sender = async () => ({ ok: true });
  // One message per tick per mailbox; skip the gap by moving the clock.
  for (let i = 0; i < contacts.length; i++) await runSendTick(ok, new Date(Date.now() + (i + 1) * 5 * 60_000));
  const sent = await db.select().from(sentMessage).where(eq(sentMessage.campaignId, created.id));
  return { campaignId: created.id, boxId: box.id, sent };
}

const enrolmentOf = async (campaignId: string, email: string) => {
  const [row] = await db
    .select({ status: campaignContact.status, reason: campaignContact.stopReason })
    .from(campaignContact)
    .innerJoin(contact, eq(contact.id, campaignContact.contactId))
    .where(and(eq(campaignContact.campaignId, campaignId), eq(contact.email, email)));
  return row;
};

describe("pollMailbox", () => {
  it("stores replies in a thread, stops the sequence, keeps auto-replies running and ignores unrelated mail", async () => {
    const d = `acme-${tag()}.example`;
    const [ola, ewa] = [`ola@${d}`, `ewa@${d}`];
    const { campaignId, boxId, sent } = await sentCampaign([ola, ewa]);
    const toOla = sent.find((s) => s.subject === "Pytanie" && s.contactId) as (typeof sent)[number];
    const olaEmail = (await db.select({ email: contact.email }).from(contact).where(eq(contact.id, toOla.contactId)))[0].email;
    const other = olaEmail === ola ? ewa : ola;
    const { fetcher, asked } = fakeInbox([
      { from: "news@shop.example", source: await raw({ from: "news@shop.example", to: "x@y", subject: "Promo", text: "Buy" }) },
      {
        from: olaEmail,
        ids: [toOla.messageId],
        source: await raw({ from: olaEmail, to: "x@y", subject: "Re: Pytanie", date: new Date(Date.now() + 60 * 60_000), inReplyTo: toOla.messageId, references: toOla.messageId, text: "Tak, chętnie porozmawiam.\n\nW dniu 11.12 Sales pisze:\n> Dzień dobry" }),
      },
      { from: other, source: await raw({ from: other, to: "x@y", subject: "Automatyczna odpowiedź: Pytanie", headers: { "Auto-Submitted": "auto-replied" }, text: "Jestem na urlopie" }) },
    ]);
    expect(await pollMailbox(boxId, fetcher)).toBe(2);
    expect(asked.map((a) => a.from)).toContain("news@shop.example");
    expect(await pollMailbox(boxId, fetcher)).toBe(0);

    expect(await enrolmentOf(campaignId, olaEmail)).toEqual({ status: "stopped", reason: "replied" });
    expect(await enrolmentOf(campaignId, other)).toEqual({ status: "active", reason: null });
    const replies = await listReplies({ campaignId });
    expect(replies.map((r) => r.fromEmail)).toEqual([olaEmail]);
    expect(await listReplies({ campaignId, kind: "auto_reply", showHandled: true })).toHaveLength(1);
    expect(await unhandledCount()).toBeGreaterThan(0);

    const conversation = await getConversation(replies[0].id);
    expect(conversation?.thread.map((m) => m.from)).toEqual(["us", "them"]);
  });

  it("stops the whole company on request, but not for free mail domains", { timeout: 60_000 }, async () => {
    const d = `corp-${tag()}.example`;
    const free = `${tag()}@gmail.com`;
    const { campaignId, boxId, sent } = await sentCampaign([`a@${d}`, `b@${d}`, free, `${tag()}x@gmail.com`], true);
    const byEmail = async (email: string) => {
      const [c] = await db.select().from(contact).where(eq(contact.email, email));
      return sent.find((s) => s.contactId === c.id) as (typeof sent)[number];
    };
    const toA = await byEmail(`a@${d}`);
    const toFree = await byEmail(free);
    const { fetcher } = fakeInbox([
      { from: `a@${d}`, ids: [toA.messageId], source: await raw({ from: `a@${d}`, to: "x@y", subject: "Re: Pytanie", inReplyTo: toA.messageId, text: "Nie, dziękujemy." }) },
      { from: free, ids: [toFree.messageId], source: await raw({ from: free, to: "x@y", subject: "Re: Pytanie", inReplyTo: toFree.messageId, text: "Może później." }) },
    ]);
    await pollMailbox(boxId, fetcher);
    expect(await enrolmentOf(campaignId, `b@${d}`)).toEqual({ status: "stopped", reason: "replied" });
    const stillActive = (await db.select({ status: campaignContact.status }).from(campaignContact).where(eq(campaignContact.campaignId, campaignId))).filter((r) => r.status === "active");
    expect(stillActive).toHaveLength(1);
  });

  it("marks the contact invalid on a permanent bounce report", async () => {
    const email = `gone@bounce-${tag()}.example`;
    const { campaignId, boxId, sent } = await sentCampaign([email]);
    const report = await raw({
      from: "MAILER-DAEMON@mx.example",
      to: "x@y",
      subject: "Undelivered Mail Returned to Sender",
      text: `Action: failed\nStatus: 5.1.1\n\nMessage-ID: ${sent[0].messageId}`,
    });
    const { fetcher } = fakeInbox([{ from: "mailer-daemon@mx.example", source: report }]);
    expect(await pollMailbox(boxId, fetcher)).toBe(1);
    const [person] = await db.select().from(contact).where(eq(contact.email, email));
    expect(person.emailStatus).toBe("invalid");
    expect(await enrolmentOf(campaignId, email)).toEqual({ status: "stopped", reason: "bounced" });
  });
});

describe("unverified senders", () => {
  it("cannot stop a whole company or block anyone by email alone", async () => {
    const d = `spoof-${tag()}.example`;
    const { campaignId, boxId } = await sentCampaign([`boss@${d}`, `team@${d}`], true);
    const spoof = await raw({ from: `boss@${d}`, to: "x@y", subject: "Proszę mnie usunąć", text: "Usuńcie nas wszystkich" });
    await pollMailbox(boxId, fakeInbox([{ from: `boss@${d}`, source: spoof }]).fetcher);
    expect(await enrolmentOf(campaignId, `boss@${d}`)).toEqual({ status: "stopped", reason: "replied" });
    expect(await enrolmentOf(campaignId, `team@${d}`)).toEqual({ status: "active", reason: null });
    const [stored] = await db.select().from(reply).where(eq(reply.fromEmail, `boss@${d}`));
    expect(stored.verified).toBe(false);
    await classifyPending(async (input) => (input.replyText.includes("Usuńcie") ? { ok: true, value: { category: "unsubscribe", summary: "x" } } : { ok: false, error: "ai_failed" }));
    expect(await db.select().from(suppression).where(eq(suppression.value, `boss@${d}`))).toEqual([]);

    // A member who read it can still block the sender.
    expect(await setReplyCategory(stored.id, "unsubscribe")).toEqual({ ok: true });
    expect(await db.select().from(suppression).where(eq(suppression.value, `boss@${d}`))).toHaveLength(1);
  });
});

describe("classification", () => {
  it("applies AI and member categories: leads and unsubscribes", async () => {
    const d = `lead-${tag()}.example`;
    const [hot, cold] = [`hot@${d}`, `cold@${d}`];
    const { boxId, sent } = await sentCampaign([hot, cold]);
    const messages = [];
    for (const email of [hot, cold]) {
      const [c] = await db.select().from(contact).where(eq(contact.email, email));
      const s = sent.find((m) => m.contactId === c.id) as (typeof sent)[number];
      messages.push({ from: email, ids: [s.messageId], source: await raw({ from: email, to: "x@y", subject: "Re", inReplyTo: s.messageId, text: email === hot ? "Zadzwońmy" : "Proszę mnie usunąć" }) });
    }
    await pollMailbox(boxId, fakeInbox(messages).fetcher);
    const seen: string[] = [];
    const fake: Classifier = async (input) => {
      seen.push(input.replyText);
      return input.replyText.includes("Zadzwońmy") ? { ok: true, value: { category: "meeting", summary: "Chce rozmowy." } } : { ok: false, error: "ai_failed" };
    };
    await classifyPending(fake);
    expect(seen).toEqual(expect.arrayContaining(["Zadzwońmy", "Proszę mnie usunąć"]));
    expect((await listLeads()).map((l) => l.email)).toContain(hot);

    const [coldReply] = await db.select().from(reply).where(eq(reply.fromEmail, cold));
    expect(coldReply).toMatchObject({ category: null, classifyAttempts: 1 });
    expect(await setReplyCategory(coldReply.id, "unsubscribe")).toEqual({ ok: true });
    expect(await db.select().from(suppression).where(eq(suppression.value, cold))).toHaveLength(1);
    expect(await setReplyCategory(coldReply.id, "not_now")).toEqual({ ok: true });
    expect(await db.select().from(suppression).where(eq(suppression.value, cold))).toEqual([]);
    expect(await setReplyCategory(coldReply.id, "unsubscribe")).toEqual({ ok: true });
    // Once a member blocks the address too, a category change no longer lifts it.
    await addSuppressions(actor, [{ kind: "email", value: cold }]);
    expect(await setReplyCategory(coldReply.id, "other")).toEqual({ ok: true });
    expect(await db.select().from(suppression).where(eq(suppression.value, cold))).toHaveLength(1);
    await classifyPending(async () => ({ ok: true, value: { category: "interested", summary: "x" } }));
    const [after] = await db.select().from(reply).where(eq(reply.id, coldReply.id));
    expect(after).toMatchObject({ category: "other", categorySetBy: "member" });
  });
});
