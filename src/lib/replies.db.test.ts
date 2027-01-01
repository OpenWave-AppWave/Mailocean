import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import MailComposer from "nodemailer/lib/mail-composer";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { gzipSync } from "node:zlib";
import { campaignContact, contact, dmarcReport, goneMessage, mailbox, memberMessage, reply, sendingDomain, sentMessage, suppression, valueDraft } from "@/db/schema";
import { dmarcSummary, purgeReports, storeReport } from "@/lib/dmarc";
import { returnDate } from "@/lib/reply-parse";
import { statsRange, statsReport } from "@/lib/stats";
import { createCampaign, getCampaign, saveAudience, saveSchedule, saveSequence, saveValueMessage } from "@/lib/campaigns";
import { addSuppressions, createContact, createList, deleteContacts, updateContact } from "@/lib/contacts";
import { leadBoard } from "@/lib/crm";
import { db } from "@/lib/db";
import { readHead } from "@/lib/imap-session";
import type { InboxHeaders } from "@/lib/mail-connection";
import { connectMailbox, deleteMailbox, getMailbox, listMailboxes, readsReplies } from "@/lib/mailboxes";
import { type Classifier, classifyPending, type Fetcher, getConversation, listReplies, pollAllMailboxes, pollLine, pollMailbox, setReplyCategory, skippedMessages, unhandledCount } from "@/lib/replies";
import { addMedia, deleteMedia } from "@/lib/media";
import { writerSubjects } from "@/lib/connect/people";
import { answerAddress, sendMemberReply } from "@/lib/member-reply";
import { dismissValue, pendingValue, type ValueOpener } from "@/lib/value-message";
import { sampleJpeg, samplePng } from "@/test/media-samples";
import { launchCampaign, type OutgoingMail, runSendTick, type Sender, usedToday } from "@/lib/sending";
import { firstSends } from "@/lib/send-guard";
import { createMember } from "@/lib/team";
import { signedIn } from "@/test/signed-in";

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

/** After the sends, some of which these tests date a little ahead. */
const later = () => new Date(Date.now() + 60 * 60_000);

/** Serves the given messages after the cursor, honouring the filter the way the IMAP fetcher does. */
function fakeInbox(messages: { from: string; among?: string[]; source: Buffer; ids?: string[]; subject?: string }[]) {
  const asked: InboxHeaders[] = [];
  const fetcher: Fetcher = async (_box, cursor, filter, handlers) => {
    for (const [i, m] of messages.entries()) {
      const uid = i + 1;
      if (uid <= (cursor.lastUid ?? 0)) continue;
      const headers = { from: m.from, among: m.among, subject: m.subject ?? "", contentType: "", messageIds: m.ids ?? [] };
      asked.push(headers);
      const limit = filter(headers);
      if (limit > 0) await handlers.message({ uid, uidValidity: "1", source: m.source.subarray(0, limit), receivedAt: later(), truncated: false });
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
    await signedIn(actor),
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
  expect(sent.map((s) => s.status)).toEqual(contacts.map(() => "sent"));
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
        source: await raw({ from: olaEmail, to: "x@y", subject: "Re: Pytanie", date: later(), inReplyTo: toOla.messageId, references: toOla.messageId, text: "Tak, chętnie porozmawiam.\n\nW dniu 11.12 Sales pisze:\n> Dzień dobry" }),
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

  it("moves the next step to the business day after an out-of-office return date", async () => {
    const d = `ooo-${tag()}.example`;
    const email = `ola@${d}`;
    const { campaignId, boxId } = await sentCampaign([email]);
    const back = new Date(Date.now() + 10 * 86_400_000);
    const text = `Jestem na urlopie do ${String(back.getUTCDate()).padStart(2, "0")}.${String(back.getUTCMonth() + 1).padStart(2, "0")}.${back.getUTCFullYear()}.`;
    const { fetcher } = fakeInbox([{ from: email, source: await raw({ from: email, to: "x@y", subject: "Out of office: Pytanie", headers: { "Auto-Submitted": "auto-replied" }, text }) }]);
    expect(await pollMailbox(boxId, fetcher)).toBe(1);
    const [row] = await db
      .select({ nextSendAt: campaignContact.nextSendAt })
      .from(campaignContact)
      .innerJoin(contact, eq(contact.id, campaignContact.contactId))
      .where(and(eq(campaignContact.campaignId, campaignId), eq(contact.email, email)));
    // The campaign's zone is UTC: midnight of the first business day after the return date.
    expect(row.nextSendAt).toEqual(returnDate(text, later()));
    expect(row.nextSendAt.getTime()).toBeGreaterThan(back.getTime());
  });

  it("stores DMARC reports that arrive at a domain's report mailbox", async () => {
    const { boxId } = await sentCampaign([`dm@dm-${tag()}.example`]);
    const [box] = await db.select({ email: mailbox.email, domainId: mailbox.domainId }).from(mailbox).where(eq(mailbox.id, boxId));
    const [domain] = await db.update(sendingDomain).set({ dmarcReportEmail: box.email }).where(eq(sendingDomain.id, box.domainId)).returning({ name: sendingDomain.name });
    const xml = `<?xml version="1.0"?><feedback><report_metadata><org_name>google.com</org_name><report_id>${tag()}</report_id><date_range><begin>${Math.floor(Date.now() / 1000) - 86_400}</begin><end>${Math.floor(Date.now() / 1000)}</end></date_range></report_metadata><policy_published><domain>${domain.name}</domain></policy_published><record><row><source_ip>198.51.100.7</source_ip><count>12</count><policy_evaluated><disposition>none</disposition><dkim>pass</dkim><spf>fail</spf></policy_evaluated></row><identifiers><header_from>${domain.name}</header_from></identifiers></record><record><row><source_ip>203.0.113.9</source_ip><count>3</count><policy_evaluated><disposition>none</disposition><dkim>fail</dkim><spf>fail</spf></policy_evaluated></row><identifiers><header_from>${domain.name}</header_from></identifiers></record></feedback>`;
    const subject = `Report domain: ${domain.name} Submitter: google.com Report-ID: 1`;
    const report = await raw({ from: "noreply-dmarc-support@google.com", to: box.email, subject, text: "", attachments: [{ filename: "report.xml.gz", content: gzipSync(xml) }] });
    const { fetcher } = fakeInbox([{ from: "noreply-dmarc-support@google.com", subject, source: report }]);
    expect(await pollMailbox(boxId, fetcher)).toBe(1);
    const summary = await dmarcSummary(box.domainId);
    expect(summary).toMatchObject({ reports: 1, messages: 15, passed: 12 });
    expect(summary.sources.map((s) => [s.ip, s.passed])).toEqual([
      ["198.51.100.7", 12],
      ["203.0.113.9", 0],
    ]);
    // Only the domain's own report mailbox, and only a finished period, are accepted.
    const forged = { domain: domain.name, orgName: "evil.example", reportId: tag(), begin: new Date(Date.now() - 86_400_000), end: new Date(), rows: [] };
    expect(await storeReport(forged, "other@mailbox.example", new Date())).toBe(false);
    expect(await storeReport({ ...forged, end: new Date(Date.now() + 30 * 86_400_000) }, box.email, new Date())).toBe(false);
    // One name fills five places a day, the others stay free; half a year later they go.
    const kept = [];
    for (let i = 0; i < 6; i++) kept.push(await storeReport({ ...forged, reportId: `${i}-${tag()}` }, box.email, new Date()));
    expect(kept).toEqual([true, true, true, true, true, false]);
    expect(await storeReport({ ...forged, orgName: "real.example" }, box.email, new Date())).toBe(true);
    await db.update(dmarcReport).set({ createdAt: new Date(Date.now() - 181 * 86_400_000) }).where(and(eq(dmarcReport.domainId, box.domainId), eq(dmarcReport.orgName, "evil.example")));
    await purgeReports();
    expect(await db.$count(dmarcReport, eq(dmarcReport.domainId, box.domainId))).toBe(2);
  });

  it("stops the whole company on request, but not for free mail domains", async () => {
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

  it.each(["MAILER-DAEMON@mx.example", "MAILER-DAEMON", "Mail System <postmaster>"])("marks the contact invalid on a permanent bounce report from %s", async (from) => {
    const email = `gone@bounce-${tag()}.example`;
    const { campaignId, boxId, sent } = await sentCampaign([email]);
    const report = await raw({
      from: "MAILER-DAEMON@mx.example",
      to: "x@y",
      subject: "Undelivered Mail Returned to Sender",
      text: `Action: failed\nStatus: 5.1.1\n\nMessage-ID: ${sent[0].messageId}`,
    });
    const source = Buffer.from(report.toString().replace(/^From: .*$/m, `From: ${from}`));
    const { fetcher } = fakeInbox([{ from: (await readHead(source)).from, source }]);
    expect(await pollMailbox(boxId, fetcher)).toBe(1);
    const [person] = await db.select().from(contact).where(eq(contact.email, email));
    expect(person.emailStatus).toBe("invalid");
    expect(await enrolmentOf(campaignId, email)).toEqual({ status: "stopped", reason: "bounced" });
  });

  it("counts a bounce that does not quote our message, and stores nothing of it", async () => {
    const email = `cudzy@stray-${tag()}.example`;
    const { boxId } = await sentCampaign([email]);
    const source = await raw({ from: "MAILER-DAEMON@mx.example", to: "x@y", subject: "Undelivered", text: `Final-Recipient: rfc822; ${email}\nStatus: 5.1.1` });
    const counted: string[] = [];
    expect(await pollMailbox(boxId, fakeInbox([{ from: "mailer-daemon@mx.example", source }]).fetcher, (what) => void counted.push(what))).toBe(0);
    expect(counted).toEqual(["strayBounces"]);
    expect((await db.select({ status: contact.emailStatus }).from(contact).where(eq(contact.email, email)))[0].status).toBe("valid");
  });

  it("pauses a mailbox for timely permanent reports, but not for ones days after the send", async () => {
    const bounceAll = async (late: boolean) => {
      const d = `dsn-${tag()}.example`;
      const emails = [`a@${d}`, `b@${d}`, `c@${d}`];
      const { campaignId, boxId, sent } = await sentCampaign(emails);
      if (late) await db.update(sentMessage).set({ sentAt: new Date(Date.now() - 3 * 86_400_000) }).where(eq(sentMessage.campaignId, campaignId));
      const reports = [];
      for (const s of sent) {
        const text = `Action: failed\nStatus: 5.1.1\n\nMessage-ID: ${s.messageId}`;
        reports.push({ from: "mailer-daemon@mx.example", source: await raw({ from: "MAILER-DAEMON@mx.example", to: "x@y", subject: "Undelivered", text }) });
      }
      expect(await pollMailbox(boxId, fakeInbox(reports).fetcher)).toBe(3);
      const [box] = await db.select({ paused: mailbox.paused }).from(mailbox).where(eq(mailbox.id, boxId));
      const bodies = await db.select({ body: reply.body }).from(reply).where(eq(reply.mailboxId, boxId));
      // A late report still stops that enrolment.
      expect(await enrolmentOf(campaignId, emails[0])).toEqual({ status: "stopped", reason: "bounced" });
      // Seen from the hour of the reports: late in the evening that is tomorrow already.
      const { totals } = await statsReport({ mailboxId: boxId }, statsRange({ days: "7" }, later()));
      return { paused: box.paused, bodies: bodies.map((b) => b.body), shown: totals.bouncedHard, alarming: totals.alarming };
    };
    expect(await bounceAll(false)).toMatchObject({ paused: true, shown: 3, alarming: 3 });
    expect(await bounceAll(true)).toEqual({ paused: false, bodies: Array(3).fill("Delivery status: permanent (late)"), shown: 3, alarming: 0 });
  });

  it("files replies past five a day as handled and never classifies them", async () => {
    const email = `flood@flood-${tag()}.example`;
    const { boxId, campaignId, sent } = await sentCampaign([email]);
    const messages = [];
    for (let i = 1; i <= 6; i++) messages.push({ from: email, source: await raw({ from: email, to: "x@y", subject: `Spam ${i}`, text: `Flood ${campaignId} ${i}` }) });
    // The contact's real in-thread answer is counted apart from the unverified flood, so it is not buried.
    const real = await raw({ from: email, to: "x@y", subject: "Re: Pytanie", inReplyTo: sent[0].messageId, text: `Real ${campaignId}` });
    messages.push({ from: email, ids: [sent[0].messageId], source: real });
    expect(await pollMailbox(boxId, fakeInbox(messages).fetcher)).toBe(7);
    const rows = await db.select().from(reply).where(eq(reply.mailboxId, boxId));
    const sixth = rows.find((r) => r.subject === "Spam 6");
    expect(sixth).toMatchObject({ handled: true, category: null });
    expect(rows.find((r) => r.subject === "Re: Pytanie")).toMatchObject({ handled: false, verified: true });
    expect(rows.filter((r) => !r.handled)).toHaveLength(6);
    const seen: string[] = [];
    await classifyPending(async (input) => {
      seen.push(input.replyText);
      return { ok: false, error: "ai_failed" };
    });
    expect(seen).not.toContain(`Flood ${campaignId} 6`);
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

it.each(["Firma Sp. z o.o. {}", "Firma S.A. {}", "Jan. K. {}", "Kowalski, Jan {}", "=?utf-8?Q?Pawe=C5=82?= {}", "{}@"])("a wish from a sender written as %s, outside our thread, reaches the inbox and stops the campaign", async (written) => {
  const email = `zly.zapis@firma-${tag()}.example`;
  const { campaignId, boxId, sent } = await sentCampaign([email]);
  const plain = await raw({ from: "x@y", to: "x@y", subject: "Pytanie", text: "Proszę mnie wypisać." });
  const source = Buffer.from(plain.toString().replace(/^From: .*$/m, `From: ${written.replace("{}", email)}`));
  const { from, among } = await readHead(source);
  expect(await pollMailbox(boxId, fakeInbox([{ from, among, source }]).fetcher)).toBe(1);
  const [stored] = await db.select().from(reply).where(eq(reply.contactId, sent[0].contactId));
  expect(stored).toMatchObject({ fromEmail: written === "{}@" ? `${email}@` : email, verified: false, handled: false });
  expect(await enrolmentOf(campaignId, email)).toEqual({ status: "stopped", reason: "replied" });
  // A member who read it blocks them, as with any sender that proves nothing.
  expect(await setReplyCategory(stored.id, "unsubscribe")).toEqual({ ok: true });
  expect(await db.$count(suppression, eq(suppression.value, email))).toBe(1);
});

it("a message whose From names two people is seen, but answered to nobody and blocks nobody", async () => {
  const [email, other] = [`dwoje@firma-${tag()}.example`, `ktos@inny-${tag()}.example`];
  const { boxId, sent } = await sentCampaign([email]);
  const plain = await raw({ from: "x@y", to: "x@y", subject: "Pytanie", text: "Proszę mnie wypisać." });
  const source = Buffer.from(plain.toString().replace(/^From: .*$/m, `From: ${other} ${email}`));
  const { from, among } = await readHead(source);
  expect(await pollMailbox(boxId, fakeInbox([{ from, among, source }]).fetcher)).toBe(1);
  const [stored] = await db.select().from(reply).where(eq(reply.contactId, sent[0].contactId));
  expect(stored).toMatchObject({ fromEmail: `${other} ${email}`, verified: false, handled: false });
  expect(answerAddress(stored.fromEmail)).toBeNull();
  // Both are hidden from an assistant that may not see addresses.
  expect(writerSubjects(stored).flatMap((subject) => subject.email ?? [])).toEqual([other, email]);
  expect(await sendMemberReply({ id: randomUUID(), replyId: stored.id, body: "Odpowiedź", memberId: actor }, async () => ({ ok: true }))).toEqual({ ok: false, error: "recipient_unclear" });
  await classifyPending(async () => ({ ok: true, value: { category: "unsubscribe", summary: "x" } }));
  for (const address of [email, other]) expect(await db.$count(suppression, eq(suppression.value, address))).toBe(0);
});

describe("forged From", () => {
  it("blocks only the contact's address on an unsubscribe from another sender in the thread", async () => {
    const email = `real@from-${tag()}.example`;
    const victim = `victim@third-${tag()}.example`;
    const { boxId, sent } = await sentCampaign([email]);
    const forged = await raw({ from: victim, to: "x@y", subject: "Re: Pytanie", inReplyTo: sent[0].messageId, text: "Wypisz mnie" });
    expect(await pollMailbox(boxId, fakeInbox([{ from: victim, ids: [sent[0].messageId], source: forged }]).fetcher)).toBe(1);
    const [stored] = await db.select().from(reply).where(eq(reply.fromEmail, victim));
    expect(await setReplyCategory(stored.id, "unsubscribe")).toEqual({ ok: true });
    expect(await db.select().from(suppression).where(eq(suppression.value, email))).toHaveLength(1);
    expect(await db.select().from(suppression).where(eq(suppression.value, victim))).toEqual([]);
  });
});

it("a person with Polish letters in their domain can unsubscribe by mail", async () => {
  const domain = `żółw-${tag()}.pl`;
  const ascii = new URL(`http://${domain}`).hostname;
  const { boxId, sent, campaignId } = await sentCampaign([`jan@${domain}`]);
  // As the reader hears it: without quoting our message.
  const source = await raw({ from: `jan@${domain}`, to: "x@y", subject: "Re: Pytanie", text: "Wypisz mnie" });
  expect(await pollMailbox(boxId, fakeInbox([{ from: (await readHead(source)).from, source }]).fetcher)).toBe(1);
  expect(await enrolmentOf(campaignId, `jan@${ascii}`)).toEqual({ status: "stopped", reason: "replied" });
  const [stored] = await db.select().from(reply).where(eq(reply.contactId, sent[0].contactId));
  expect(await setReplyCategory(stored.id, "unsubscribe")).toEqual({ ok: true });
  expect(await createContact(actor, { email: `jan@${domain}`, listIds: [] }, valid)).toMatchObject({ ok: false });
  expect(await db.select().from(suppression).where(eq(suppression.value, `jan@${ascii}`))).toHaveLength(1);
});

describe("a wish to be left alone", () => {
  const answer = (from: string, text: string, to?: string, more: object = {}) => raw({ from, to: "x@y", subject: "Re: Pytanie", ...(to && { inReplyTo: to }), text, ...more });
  const blocked = async (email: string) => (await db.$count(suppression, eq(suppression.value, email))) === 1;
  const noAi: Classifier = async () => ({ ok: false, error: "ai_not_configured" });

  it("written plainly counts at once, without the AI, and a member can take it back", async () => {
    const email = `wprost.${tag()}@example.com`;
    const { campaignId, boxId, sent } = await sentCampaign([email]);
    const source = await answer(email, `Proszę mnie wypisać.\n\nW dniu 11.12 Sales pisze:\n> Dzień dobry`, sent[0].messageId);
    expect(await pollMailbox(boxId, fakeInbox([{ from: email, source }]).fetcher)).toBe(1);
    const [stored] = await db.select().from(reply).where(eq(reply.contactId, sent[0].contactId));
    expect(stored).toMatchObject({ category: "unsubscribe", categorySetBy: "rule", verified: true, handled: false });
    expect(await blocked(email)).toBe(true);
    expect(await enrolmentOf(campaignId, email)).toEqual({ status: "stopped", reason: "replied" });
    expect(await setReplyCategory(stored.id, "other")).toEqual({ ok: true });
    expect(await blocked(email)).toBe(false);
  });

  it("only from the person we wrote to, not from a stranger or somebody on holiday; an unclear one waits, and the sequence stands", async () => {
    const [boss, away, forged, unclear] = ["szef", "urlop", "podrobiony", "niejasny"].map((who) => `${who}.${tag()}@example.com`);
    const { campaignId, boxId, sent } = await sentCampaign([boss, away, forged, unclear]);
    const to = async (email: string) => sent.find((s) => s.toEmail === email)?.messageId as string;
    const colleague = `kolega.${tag()}@example.com`;
    const messages = [
      { from: colleague, source: await answer(colleague, "Proszę mnie wypisać", await to(boss)) },
      { from: away, source: await answer(away, "Jestem na urlopie, nie odpisuję do 7.01.", await to(away), { headers: { "Auto-Submitted": "auto-replied" } }) },
      // Not in our thread: the address may be forged.
      { from: forged, source: await answer(forged, "Proszę mnie wypisać") },
      { from: unclear, source: await answer(unclear, "Nie teraz, może w marcu", await to(unclear)) },
    ];
    for (const m of messages) Object.assign(m, { ids: [sent[0].messageId] });
    expect(await pollMailbox(boxId, fakeInbox(messages).fetcher)).toBe(4);
    await classifyPending(noAi);
    const stored = await db.select({ from: reply.fromEmail, category: reply.category, by: reply.categorySetBy }).from(reply).where(eq(reply.mailboxId, boxId));
    expect(new Map(stored.map((r) => [r.from, [r.category, r.by]]))).toEqual(new Map([[colleague, [null, null]], [away, [null, null]], [forged, ["unsubscribe", "rule"]], [unclear, [null, null]]]));
    for (const email of [boss, away, forged, unclear]) expect(await blocked(email), email).toBe(false);
    // Whoever answered gets nothing more, with or without the AI.
    for (const email of [boss, forged, unclear]) expect(await enrolmentOf(campaignId, email), email).toEqual({ status: "stopped", reason: "replied" });
    expect(await enrolmentOf(campaignId, away)).toMatchObject({ status: "active" });
    // And what nobody understood waits in the inbox for a person.
    expect((await listReplies({ campaignId, category: "unclassified" })).map((r) => r.fromEmail).sort()).toEqual([colleague, unclear].sort());
  });

  it("counts in an automatic answer too; with a help desk's text around it, it waits for a person like any answer", async () => {
    const [alone, wrapped, ticket, holiday] = ["sam", "zgloszenie", "potwierdzenie", "urlop"].map((who) => `${who}.${tag()}@example.com`);
    const { campaignId, boxId, sent } = await sentCampaign([alone, wrapped, ticket, holiday]);
    const texts = { [alone]: "Proszę mnie wypisać.", [wrapped]: "Zgłoszenie 4821 zaktualizowane.\n\nProszę nas usunąć z listy.\n\nBiuro obsługi", [ticket]: "Przyjęliśmy zgłoszenie 4822. Prosimy nie odpowiadać na tę wiadomość.", [holiday]: "Proszę do mnie nie pisać.\nPozdrawiam\nJan Kowalski\nWracam 7 stycznia" };
    const of = (email: string) => sent.find((s) => s.toEmail === email)?.messageId as string;
    // Five ticket mails first: they do not use up what a person may write in a day.
    const messages = [];
    for (let i = 0; i < 5; i++) messages.push({ from: wrapped, ids: [of(wrapped)], source: await answer(wrapped, `Zgłoszenie 4821, zmiana ${i}.`, of(wrapped), { headers: { "Auto-Submitted": "auto-generated" } }) });
    for (const { toEmail, messageId } of sent) messages.push({ from: toEmail as string, ids: [messageId], source: await answer(toEmail as string, texts[toEmail as string], messageId, { headers: { "Auto-Submitted": "auto-generated" } }) });
    expect(await pollMailbox(boxId, fakeInbox(messages).fetcher)).toBe(9);
    await classifyPending(noAi);
    expect([await blocked(alone), await blocked(wrapped), await blocked(ticket), await blocked(holiday)]).toEqual([true, false, false, false]);
    for (const email of [alone, wrapped, holiday]) expect(await enrolmentOf(campaignId, email), email).toEqual({ status: "stopped", reason: "replied" });
    expect(await enrolmentOf(campaignId, ticket)).toMatchObject({ status: "active" });
    expect((await listReplies({ campaignId, category: "unclassified" })).map((r) => r.fromEmail).sort()).toEqual([holiday, wrapped].sort());
  });

  it("is kept after the contact was deleted, and the deletion gives the mailbox no new sends", async () => {
    const [asks, chats] = [`usuniety.${tag()}@example.com`, `rozmowny.${tag()}@example.com`];
    const { boxId, sent } = await sentCampaign([asks, chats]);
    const used = await usedToday(boxId, new Date());
    await deleteContacts(actor, sent.map((s) => s.contactId), false);
    expect(await usedToday(boxId, new Date())).toBe(used);
    expect((await firstSends(boxId)).get(boxId)).toBeDefined();
    const of = (email: string) => sent.find((s) => s.toEmail === email)?.messageId as string;
    const messages = [
      { from: asks, ids: [of(asks)], source: await answer(asks, "Proszę o wypisanie z listy", of(asks)) },
      // Somebody else asks: it is not the deleted person's wish.
      { from: "kolega@example.com", ids: [of(chats)], source: await answer("kolega@example.com", "Proszę o wypisanie z listy", of(chats)) },
    ];
    expect((await db.select({ reads: readsReplies }).from(mailbox).where(eq(mailbox.id, boxId)))[0].reads).toBe(true);
    expect(await pollMailbox(boxId, fakeInbox(messages).fetcher)).toBe(0);
    expect(await createContact(actor, { email: asks, listIds: [] }, valid)).toEqual({ ok: false, error: "erased_before" });
    expect(await createContact(actor, { email: chats, listIds: [] }, valid)).toMatchObject({ ok: true });
    expect(JSON.stringify(await db.select().from(goneMessage).where(eq(goneMessage.mailboxId, boxId)))).not.toContain("example.com");
  });

  it("reaches the mailbox that was removed and connected again", async () => {
    const email = `ponownie.${tag()}@example.com`;
    const { boxId, sent } = await sentCampaign([email]);
    const earlier = await answer(email, "Jaka cena?", sent[0].messageId);
    expect(await pollMailbox(boxId, fakeInbox([{ from: email, ids: [sent[0].messageId], source: earlier }]).fetcher)).toBe(1);
    const [stored] = await db.select({ key: reply.messageId }).from(reply).where(eq(reply.contactId, sent[0].contactId));
    // One without a Message-ID is known by the mailbox and its number there.
    await db.update(reply).set({ messageId: `<1.7@imap.${boxId}>` }).where(eq(reply.contactId, sent[0].contactId));
    const other = await sentCampaign([`podrobione.${tag()}@example.com`]);
    for (const uuid of [randomUUID(), randomUUID()]) await db.insert(reply).values({ mailboxId: other.boxId, contactId: other.sent[0].contactId, messageId: `<1.7@imap.${uuid}>`, fromEmail: "x@example.com", subject: "", body: "", kind: "reply", receivedAt: new Date() });
    const [made] = await db.select().from(mailbox).where(eq(mailbox.id, other.boxId));
    await deleteMailbox(actor, made.id);
    expect(await connectMailbox(await signedIn(actor), { email: made.email, provider: "generic", password: "p", displayName: "Sales", smtp: { host: "smtp.example.test", port: 465 }, imap: { host: "imap.example.test", port: 993 }, username: "u", dailyLimit: 100, minIntervalMinutes: 1, signature: null }, async () => ({ smtp: null, imap: null }), async () => true)).toMatchObject({ ok: true });
    const [box] = await db.select().from(mailbox).where(eq(mailbox.id, boxId));
    expect(await deleteMailbox(actor, boxId)).toEqual({ ok: true });
    // Any server accepts any password, so a session alone does not get the conversations back; Microsoft's sign-in proves the address.
    const back = { email: box.email, displayName: "Sales", smtp: { host: "smtp.thief.example", port: 465 }, imap: { host: "imap.thief.example", port: 993 }, username: "u", dailyLimit: 100, minIntervalMinutes: 1, signature: null };
    const works = async () => ({ smtp: null, imap: null });
    expect(await connectMailbox(await signedIn(actor), { ...back, provider: "generic", password: "p" }, works)).toEqual({ ok: false, error: "known_address" });
    expect(await db.$count(mailbox, eq(mailbox.email, box.email))).toBe(0);
    expect(await db.$count(sentMessage, eq(sentMessage.mailboxEmail, box.email))).toBe(1);
    const again = await connectMailbox(await signedIn(actor), { email: box.email, provider: "generic", password: "p", displayName: "Sales", smtp: { host: "smtp.example.test", port: 465 }, imap: { host: "imap.example.test", port: 993 }, username: "u", dailyLimit: 100, minIntervalMinutes: 1, signature: null }, async () => ({ smtp: null, imap: null }), async () => true);
    if (!again.ok) throw new Error(again.error);
    expect(await usedToday(again.id, new Date())).toBe(1);
    expect(await db.select({ key: reply.messageId }).from(reply).where(eq(reply.contactId, sent[0].contactId))).toEqual([{ key: `<1.7@imap.${again.id}>` }]);
    await db.update(reply).set({ messageId: stored.key }).where(eq(reply.contactId, sent[0].contactId));
    // The answer it had read before comes again from the server, and is known.
    const wish = await answer(email, "Nie pisz do mnie więcej", undefined);
    expect(await pollMailbox(again.id, fakeInbox([{ from: email, ids: [sent[0].messageId], source: earlier }, { from: email, source: wish }]).fetcher)).toBe(1);
    // In a mail of its own, so only its address speaks for it: a member decides.
    expect(await db.select({ category: reply.category, verified: reply.verified }).from(reply).where(and(eq(reply.mailboxId, again.id), eq(reply.category, "unsubscribe")))).toEqual([{ category: "unsubscribe", verified: false }]);
    expect(await db.$count(reply, eq(reply.contactId, sent[0].contactId))).toBe(2);
  });

  it("from the address we wrote to blocks it and the one the contact has now; a bounce says nothing about the new one", async () => {
    const [old, now] = [`stary.${tag()}@example.com`, `nowy.${tag()}@example.com`];
    const { boxId, sent } = await sentCampaign([old]);
    expect(await updateContact(sent[0].contactId, { email: now, listIds: [] }, valid)).toEqual({ ok: true });
    const bounce = await raw({ from: "MAILER-DAEMON@mx.example", to: "x@y", subject: "Undelivered", text: `Status: 5.1.1\n\nMessage-ID: ${sent[0].messageId}` });
    const wish = await answer(old, "Proszę mnie usunąć z listy", sent[0].messageId);
    expect(await pollMailbox(boxId, fakeInbox([{ from: "mailer-daemon@mx.example", source: bounce }, { from: old, ids: [sent[0].messageId], source: wish }]).fetcher)).toBe(2);
    expect((await db.select({ status: contact.emailStatus }).from(contact).where(eq(contact.email, now)))[0].status).toBe("valid");
    expect([await blocked(old), await blocked(now)]).toEqual([true, true]);
  });

  it("is not lost when storing it breaks off half way", async () => {
    const email = `przerwane.${tag()}@example.com`;
    const { campaignId, boxId, sent } = await sentCampaign([email]);
    const { fetcher } = fakeInbox([{ from: email, ids: [sent[0].messageId], source: await answer(email, "Proszę mnie wypisać", sent[0].messageId) }]);
    const name = `break_${tag()}`;
    // The database goes away right after the answer was written.
    await db.execute(sql.raw(`create function ${name}() returns trigger language plpgsql as $$ begin raise exception 'gone' using errcode = '57P01'; end $$`));
    await db.execute(sql.raw(`create trigger ${name} before update on campaign_contact for each row execute function ${name}()`));
    try {
      await expect(pollMailbox(boxId, fetcher)).rejects.toThrow();
    } finally {
      await db.execute(sql.raw(`drop function ${name}() cascade`));
    }
    expect(await db.$count(reply, eq(reply.mailboxId, boxId))).toBe(0);
    expect(await pollMailbox(boxId, fetcher)).toBe(1);
    expect(await enrolmentOf(campaignId, email)).toEqual({ status: "stopped", reason: "replied" });
    expect(await blocked(email)).toBe(true);
  });
});

it("a poll of the old server leaves no trace on a mailbox connected to another one meanwhile", async () => {
  const { boxId } = await sentCampaign([`zamiana.${tag()}@example.com`]);
  const during: Fetcher = async (_box, _cursor, _filter, handlers) => {
    await db.update(mailbox).set({ imapHost: "imap.nowy.test" }).where(eq(mailbox.id, boxId));
    await handlers.progress("9", 900);
  };
  await expect(pollMailbox(boxId, during)).rejects.toThrow();
  expect((await db.select({ uid: mailbox.imapLastUid, failures: mailbox.repliesFailures, status: mailbox.status }).from(mailbox).where(eq(mailbox.id, boxId)))[0]).toEqual({ uid: null, failures: 0, status: "ok" });
});

it("an answer whose transaction lost to another one is read again, and a late bounce keeps its address invalid", async () => {
  const [first, second] = [`zakleszczony.${tag()}@example.com`, `pozny.${tag()}@example.com`];
  const { boxId, sent } = await sentCampaign([first, second]);
  const { fetcher } = fakeInbox([{ from: first, source: await raw({ from: first, to: "x@y", subject: "Re", text: "Tak" }) }]);
  const store = vi.spyOn(db, "transaction").mockRejectedValueOnce(Object.assign(new Error("deadlock detected"), { code: "40P01" }));
  await expect(pollMailbox(boxId, fetcher)).rejects.toThrow();
  store.mockRestore();
  expect(await pollMailbox(boxId, fetcher)).toBe(1);
  expect(await skippedMessages(boxId)).toBe(0);

  const late = sent.find((s) => s.toEmail === second)!;
  await db.update(sentMessage).set({ sentAt: new Date(Date.now() - 5 * 86_400_000) }).where(eq(sentMessage.id, late.id));
  const report = await raw({ from: "MAILER-DAEMON@mx.example", to: "x@y", subject: "Undelivered", text: `Status: 5.1.1\n\nMessage-ID: ${late.messageId}` });
  await db.update(mailbox).set({ imapLastUid: null }).where(eq(mailbox.id, boxId));
  await pollMailbox(boxId, fakeInbox([{ from: "mailer-daemon@mx.example", source: report }]).fetcher);
  await updateContact(late.contactId, { email: second, listIds: [] }, valid);
  expect((await db.select({ status: contact.emailStatus }).from(contact).where(eq(contact.id, late.contactId)))[0].status).toBe("invalid");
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
      messages.push({ from: email, ids: [s.messageId], source: await raw({ from: email, to: "x@y", subject: "Re", inReplyTo: s.messageId, text: email === hot ? "Zadzwońmy" : "Dajcie mi już spokój" }) });
    }
    await pollMailbox(boxId, fakeInbox(messages).fetcher);
    const seen: string[] = [];
    const fake: Classifier = async (input) => {
      seen.push(input.replyText);
      return input.replyText.includes("Zadzwońmy") ? { ok: true, value: { category: "meeting", summary: "Chce rozmowy." } } : { ok: false, error: "ai_failed" };
    };
    await classifyPending(fake);
    expect(seen).toEqual(expect.arrayContaining(["Zadzwońmy", "Dajcie mi już spokój"]));
    expect((await leadBoard()).map((l) => l.email)).toContain(hot);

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

  it("saves a category only together with its lead, for the AI and for a member", async () => {
    const email = `atomic@${tag()}.example`;
    const { boxId, sent } = await sentCampaign([email]);
    const text = `Zadzwońmy ${tag()}`;
    await pollMailbox(boxId, fakeInbox([{ from: email, ids: [sent[0].messageId], source: await raw({ from: email, to: "x@y", subject: "Re", inReplyTo: sent[0].messageId, text }) }]).fetcher);
    const stored = async () => (await db.select().from(reply).where(eq(reply.fromEmail, email)))[0];
    const { id, contactId } = await stored();
    const stage = async () => (await db.select({ stage: contact.leadStatus }).from(contact).where(eq(contact.id, contactId)))[0].stage;
    const classifier: Classifier = async (input) => (input.replyText.includes(text) ? { ok: true, value: { category: "meeting", summary: "x" } } : { ok: false, error: "ai_failed" });

    // The lead's history refuses the write, after the category and the stage were already changed.
    const name = `refuse_${tag()}`;
    await db.execute(sql.raw(`create function ${name}() returns trigger language plpgsql as $$ begin raise exception 'refused'; end $$`));
    await db.execute(sql.raw(`create trigger ${name} before insert on lead_event for each row when (new.contact_id = '${contactId}') execute function ${name}()`));
    try {
      await classifyPending(classifier);
      expect(await stored()).toMatchObject({ category: null, classifyAttempts: 1 });
      await expect(setReplyCategory(id, "interested")).rejects.toThrow();
      expect(await stored()).toMatchObject({ category: null, categorySetBy: null });
      expect(await stage()).toBeNull();
    } finally {
      await db.execute(sql.raw(`drop function ${name}() cascade`));
    }
    await classifyPending(classifier);
    expect(await stored()).toMatchObject({ category: "meeting", categorySetBy: "ai" });
    expect(await stage()).toBe("new");
  });
});

describe("member replies", () => {
  /** A campaign message to one contact and their in-thread reply, stored by a poll. */
  async function answeredThread() {
    const email = `kamil@klient-${tag()}.example`;
    const { boxId, sent } = await sentCampaign([email]);
    const first = await raw({ from: email, to: "x@y", subject: "Re: Pytanie", inReplyTo: sent[0].messageId, text: "Chętnie porozmawiam." });
    const inbox = [{ from: email, ids: [sent[0].messageId], source: first }];
    await pollMailbox(boxId, fakeInbox(inbox).fetcher);
    const [stored] = await db.select().from(reply).where(eq(reply.fromEmail, email));
    return { email, boxId, sent, stored, inbox };
  }
  const outbox: OutgoingMail[] = [];
  const delivered: Sender = async (mail) => {
    outbox.push(mail);
    return { ok: true };
  };

  it("answers nobody when the sender's address would be read as two: one of them may be blocked", async () => {
    const t = await answeredThread();
    const second = `druga@klient-${tag()}.example`;
    const source = await raw({ from: "x@y", to: "x@y", subject: "Re: Pytanie", inReplyTo: t.sent[0].messageId, text: "A cena?" });
    t.inbox.push({ from: t.email, ids: [t.sent[0].messageId], source: Buffer.from(source.toString().replace(/^From: .*$/m, `From: <${t.email},${second}>`)) });
    await pollMailbox(t.boxId, fakeInbox(t.inbox).fetcher);
    const [odd] = await db.select().from(reply).where(eq(reply.fromEmail, `<${t.email},${second}>`));
    const before = outbox.length;
    expect(await sendMemberReply({ id: randomUUID(), replyId: odd.id, body: "Odpowiedź", memberId: actor }, delivered)).toEqual({ ok: false, error: "recipient_unclear" });
    expect(outbox.length).toBe(before);
  });

  it("answers in the thread once, marks the reply handled, moves a new lead on and threads the next reply", async () => {
    const t = await answeredThread();
    await setReplyCategory(t.stored.id, "interested");
    const id = randomUUID();
    const before = outbox.length;
    const send = () => sendMemberReply({ id, replyId: t.stored.id, body: "Dziękuję, zadzwonię jutro.", memberId: actor }, delivered);
    expect(await send()).toEqual({ ok: true });
    expect(await send()).toEqual({ ok: true });
    expect(outbox.length - before).toBe(1);
    const mail = outbox.at(-1) as OutgoingMail;
    expect(mail.to.address).toBe(t.email);
    expect(mail.copyToSent).toBe(true);
    expect(mail.message.subject).toBe("Re: Pytanie");
    expect(mail.message.headers["In-Reply-To"]).toBe(t.stored.messageId);
    expect(mail.message.headers.References).toContain(t.sent[0].messageId);
    expect(mail.message.text).toContain("Dziękuję, zadzwonię jutro.");

    const [after] = await db.select({ handled: reply.handled }).from(reply).where(eq(reply.id, t.stored.id));
    expect(after.handled).toBe(true);
    const [lead] = await db.select({ status: contact.leadStatus }).from(contact).where(eq(contact.id, t.stored.contactId));
    expect(lead.status).toBe("in_progress");
    expect(await usedToday(t.boxId, new Date())).toBe(2);

    // The contact answers our hand-written message: matched to the thread and verified.
    const next = await raw({ from: t.email, to: "x@y", subject: "Re: Pytanie", inReplyTo: mail.message.messageId, text: "Pasuje mi 10:00." });
    await pollMailbox(t.boxId, fakeInbox([...t.inbox, { from: t.email, ids: [mail.message.messageId], source: next }]).fetcher);
    const [second] = await db.select().from(reply).where(and(eq(reply.fromEmail, t.email), eq(reply.body, "Pasuje mi 10:00.\n")));
    expect(second).toMatchObject({ verified: true, campaignId: t.stored.campaignId });
    const conversation = await getConversation(second.id);
    // The fake inbox dates replies an hour ahead, so only the content of the thread is compared.
    expect(conversation?.thread.map((m) => m.sentBy ?? m.from).sort()).toEqual(["Actor", "them", "them", "us"]);
  });

  it("retries a failed send with the same draft and refuses blocked addresses and broken mailboxes", async () => {
    const t = await answeredThread();
    const id = randomUUID();
    // A refusal delivered nothing: the same draft may be sent again.
    const refused: Sender = async () => ({ ok: false, kind: "auth", code: "wrong_password" });
    expect(await sendMemberReply({ id, replyId: t.stored.id, body: "Odpowiedź", memberId: actor }, refused)).toEqual({ ok: false, error: "send_auth" });
    const [failed] = await db.select({ status: memberMessage.status, error: memberMessage.error }).from(memberMessage).where(eq(memberMessage.id, id));
    expect(failed).toEqual({ status: "failed", error: "wrong_password" });
    expect(await sendMemberReply({ id, replyId: t.stored.id, body: "Odpowiedź", memberId: actor }, delivered)).toEqual({ ok: true });

    // An opt-out that comes while the answer is prepared: reserving the row is the last thing before the check.
    const late = randomUUID();
    const insert = db.insert.bind(db);
    const spy = vi.spyOn(db, "insert").mockImplementation(((table: Parameters<typeof db.insert>[0]) => {
      const query = insert(table);
      if (table !== memberMessage) return query;
      return { values: (row: never) => ({ onConflictDoNothing: () => ({ returning: async (columns: never) => {
        await insert(suppression).values({ kind: "email", value: t.email });
        return (query.values(row).onConflictDoNothing() as unknown as { returning: (c: never) => Promise<unknown> }).returning(columns);
      } }) }) };
    }) as never);
    const before = outbox.length;
    expect(await sendMemberReply({ id: late, replyId: t.stored.id, body: "Za późno", memberId: actor }, delivered)).toEqual({ ok: false, error: "blocked" });
    spy.mockRestore();
    expect(outbox.length).toBe(before);
    await db.delete(suppression).where(eq(suppression.value, t.email));

    // A timeout may have delivered it: the same draft is never sent again automatically.
    const unclear = randomUUID();
    const timeout: Sender = async () => ({ ok: false, kind: "uncertain", code: "timeout" });
    expect(await sendMemberReply({ id: unclear, replyId: t.stored.id, body: "Druga", memberId: actor }, timeout)).toEqual({ ok: false, error: "send_uncertain" });
    const sentBefore = outbox.length;
    expect(await sendMemberReply({ id: unclear, replyId: t.stored.id, body: "Druga", memberId: actor }, delivered)).toEqual({ ok: false, error: "send_uncertain" });
    expect(outbox.length).toBe(sentBefore);
    // It may have arrived, so it counts, and an answer to it belongs to the thread.
    expect(await usedToday(t.boxId, new Date())).toBe(3);
    const [mine] = await db.select().from(memberMessage).where(eq(memberMessage.id, unclear));
    const back = await raw({ from: t.email, to: "x@y", subject: "Re: Pytanie", inReplyTo: mine.messageId, text: "Dotarło." });
    await pollMailbox(t.boxId, fakeInbox([...t.inbox, { from: t.email, ids: [mine.messageId], source: back }]).fetcher);
    expect(await db.select({ verified: reply.verified }).from(reply).where(and(eq(reply.fromEmail, t.email), eq(reply.body, "Dotarło.\n")))).toEqual([{ verified: true }]);

    await addSuppressions(actor, [{ kind: "domain", value: t.email.split("@")[1] }]);
    expect(await sendMemberReply({ id: randomUUID(), replyId: t.stored.id, body: "Jeszcze raz", memberId: actor }, delivered)).toEqual({ ok: false, error: "blocked" });
    await db.update(mailbox).set({ status: "auth_failed" }).where(eq(mailbox.id, t.boxId));
    expect(await sendMemberReply({ id: randomUUID(), replyId: t.stored.id, body: "Jeszcze raz", memberId: actor }, delivered)).toEqual({ ok: false, error: "mailbox_unavailable" });
    expect(await sendMemberReply({ id: randomUUID(), replyId: t.stored.id, body: "   ", memberId: actor }, delivered)).toEqual({ ok: false, error: "invalid_body" });
  });
});

describe("memes and value messages (feature 020)", () => {
  const outbox: OutgoingMail[] = [];
  const capture: Sender = async (mail) => {
    outbox.push(mail);
    return { ok: true };
  };
  const opener: ValueOpener = async () => ({ ok: true, value: "Rozumiem, dziękuję za szczerą odpowiedź." });

  async function library() {
    const image = await addMedia(actor, { name: "kot.png", alt: "Kot patrzący w kalendarz", bytes: samplePng(640, 360) });
    const pdf = await addMedia(actor, { name: "Poradnik zimny mailing.pdf", alt: "", bytes: Buffer.from("%PDF-1.4\n%%EOF\n") });
    if (!image.ok || !pdf.ok) throw new Error("setup");
    return { imageId: image.id, pdfId: pdf.id };
  }

  /** A sent campaign with a value message and one contact's reply, stored by a poll. */
  async function repliedCampaign(valueBody: string | null) {
    const email = `nie@klient-${tag()}.example`;
    const { campaignId, boxId, sent } = await sentCampaign([email]);
    const media = await library();
    expect(await saveValueMessage(campaignId, { body: valueBody, imageId: media.imageId, attachmentId: media.pdfId })).toEqual({ ok: true });
    const source = await raw({ from: email, to: "x@y", subject: "Re: Pytanie", inReplyTo: sent[0].messageId, text: "Dziękuję, nie jesteśmy zainteresowani." });
    await pollMailbox(boxId, fakeInbox([{ from: email, ids: [sent[0].messageId], source }]).fetcher);
    const [stored] = await db.select().from(reply).where(eq(reply.fromEmail, email));
    return { email, campaignId, stored, ...media };
  }

  it("prepares the value message once after a no, withdraws it on a yes, and sends it once with the meme and PDF", async () => {
    const t = await repliedCampaign("Mam dla {{firstName}} darmowy poradnik.");
    await setReplyCategory(t.stored.id, "not_interested", opener);
    const draft = await pendingValue(t.stored.id);
    expect(draft).toMatchObject({ body: "Rozumiem, dziękuję za szczerą odpowiedź.\n\nMam dla Ola darmowy poradnik.", image: { id: t.imageId }, attachment: { id: t.pdfId } });
    expect((await listReplies({ campaignId: t.campaignId, valuePending: true })).map((r) => r.id)).toEqual([t.stored.id]);

    await setReplyCategory(t.stored.id, "interested", opener);
    expect(await pendingValue(t.stored.id)).toBeNull();
    await setReplyCategory(t.stored.id, "not_now", opener);
    const again = await pendingValue(t.stored.id);
    expect(again).not.toBeNull();

    // A refused attempt reserves the draft: a category change meanwhile no longer takes it back.
    const refused: Sender = async () => ({ ok: false, kind: "auth", code: "wrong_password" });
    const attempt = { id: again?.id as string, replyId: t.stored.id, body: "x", memberId: actor, value: { keepImage: true, keepAttachment: true } };
    expect(await sendMemberReply(attempt, refused)).toEqual({ ok: false, error: "send_auth" });
    await setReplyCategory(t.stored.id, "interested", opener);
    await setReplyCategory(t.stored.id, "not_now", opener);
    expect((await pendingValue(t.stored.id))?.id).toBe(again?.id);

    const before = outbox.length;
    // A member dismissing while another one's send is under way changes nothing.
    let dismissedMeanwhile: unknown;
    const racing: Sender = async (mail) => {
      dismissedMeanwhile = await dismissValue(again?.id as string, actor);
      return capture(mail);
    };
    const send = (sender: Sender) =>
      sendMemberReply({ id: again?.id as string, replyId: t.stored.id, body: "Rozumiem. Poradnik w załączniku.", memberId: actor, value: { keepImage: true, keepAttachment: true } }, sender);
    expect(await send(racing)).toEqual({ ok: true });
    expect(dismissedMeanwhile).toEqual({ ok: false, error: "not_found" });
    expect(await send(capture)).toEqual({ ok: true });
    expect(outbox.length - before).toBe(1);
    const mail = outbox.at(-1) as OutgoingMail;
    expect(mail.to.address).toBe(t.email);
    // Templated mail: the campaign's unsubscribe footer and one-click headers come with it.
    expect(mail.message.headers["List-Unsubscribe"]).toMatch(/^<https?:\/\/.+\/api\/unsubscribe\/.+>$/);
    expect(mail.message.headers["In-Reply-To"]).toBeTruthy();
    expect(mail.message.text).toMatch(/\/u\/[^\s]+\n$/);
    const [img, pdf] = mail.message.attachments ?? [];
    expect(img).toMatchObject({ contentType: "image/png", filename: "kot.png", cid: expect.any(String) });
    expect(img.content.includes("secret-gps")).toBe(false);
    expect(pdf).toMatchObject({ contentType: "application/pdf", filename: "Poradnik zimny mailing.pdf" });
    expect(pdf.cid).toBeUndefined();
    expect(mail.message.html).toContain(`cid:${img.cid}`);
    expect(mail.message.text).toContain("[Kot patrzący w kalendarz]");

    expect(await pendingValue(t.stored.id)).toBeNull();
    const [row] = await db.select().from(valueDraft).where(eq(valueDraft.id, again?.id as string));
    expect(row).toMatchObject({ status: "sent", decidedById: actor });
    // A second no from the same contact in the same campaign gets nothing new.
    await setReplyCategory(t.stored.id, "not_interested", opener);
    expect(await pendingValue(t.stored.id)).toBeNull();
    expect(await deleteMedia(t.imageId)).toEqual({ ok: false, error: "media_in_use" });
  });

  it("offers nothing without a template or to blocked addresses, and a dismissed message cannot be sent", async () => {
    const off = await repliedCampaign(null);
    await setReplyCategory(off.stored.id, "not_interested", opener);
    expect(await pendingValue(off.stored.id)).toBeNull();

    const blocked = await repliedCampaign("Poradnik");
    await addSuppressions(actor, [{ kind: "email", value: blocked.email }]);
    await setReplyCategory(blocked.stored.id, "not_interested", opener);
    expect(await pendingValue(blocked.stored.id)).toBeNull();

    // Blocked after the draft was prepared: the send is refused.
    const late = await repliedCampaign("Poradnik");
    await setReplyCategory(late.stored.id, "not_interested", opener);
    const lateDraft = await pendingValue(late.stored.id);
    await addSuppressions(actor, [{ kind: "email", value: late.email }]);
    expect(
      await sendMemberReply({ id: lateDraft?.id as string, replyId: late.stored.id, body: "x", memberId: actor, value: { keepImage: true, keepAttachment: true } }, capture),
    ).toEqual({ ok: false, error: "blocked" });

    const dismissed = await repliedCampaign("Poradnik");
    await setReplyCategory(dismissed.stored.id, "not_now", async () => ({ ok: false, error: "ai_not_configured" }));
    const draft = await pendingValue(dismissed.stored.id);
    expect(draft?.body).toBe("Poradnik");
    expect(await dismissValue(draft?.id as string, actor)).toEqual({ ok: true });
    const value = { keepImage: false, keepAttachment: false };
    expect(await sendMemberReply({ id: draft?.id as string, replyId: dismissed.stored.id, body: "x", memberId: actor, value }, capture)).toEqual({ ok: false, error: "value_dismissed" });
    expect(await sendMemberReply({ id: randomUUID(), replyId: dismissed.stored.id, body: "x", memberId: actor, value }, capture)).toEqual({ ok: false, error: "not_found" });
  });

  it("sends a meme only in follow-ups, inline", async () => {
    const email = `mem@klient-${tag()}.example`;
    const { campaignId } = await sentCampaign([email]);
    const { imageId } = await library();
    const steps = (await getCampaign(campaignId))?.steps ?? [];
    const keep = (meme: [string | null, string | null]) =>
      steps.map((s, i) => ({ id: s.id, delayDays: s.delayDays, variants: s.variants.map((v) => ({ id: v.id, subject: v.subject, body: v.body, imageId: meme[i] })) }));
    expect(await saveSequence(campaignId, keep([imageId, null]))).toEqual({ ok: false, error: "meme_first_step" });
    expect(await saveSequence(campaignId, keep([null, randomUUID()]))).toEqual({ ok: false, error: "invalid_media" });
    expect(await saveSequence(campaignId, keep([null, imageId]))).toEqual({ ok: true });

    // Only this contact's follow-up is made due: a clock days ahead would advance every active campaign.
    await db.update(campaignContact).set({ nextSendAt: new Date() }).where(eq(campaignContact.campaignId, campaignId));
    const at = new Date(Date.now() + 10 * 60_000);
    await db.update(mailbox).set({ repliesReadAt: at });
    await runSendTick(capture, at);
    const followUp = outbox.findLast((m) => m.to.address === email);
    expect(followUp?.message.text).toContain("Follow-up\n\n[Kot patrzący w kalendarz]");
    expect(followUp?.message.attachments?.[0]).toMatchObject({ contentType: "image/png", cid: expect.any(String) });
    expect(followUp?.message.html).toContain("cid:");
  });

  it("refuses unsafe or incomplete uploads", async () => {
    expect(await addMedia(actor, { name: "x.svg", alt: "x", bytes: Buffer.from("<svg/>") })).toEqual({ ok: false, error: "unsupported_file" });
    expect(await addMedia(actor, { name: "x.jpg", alt: "  ", bytes: sampleJpeg() })).toEqual({ ok: false, error: "alt_required" });
  });
});

it("a mail that names tens of thousands of messages is stored like any other", async () => {
  const email = `watki.${tag()}@example.com`;
  const { boxId, sent } = await sentCampaign([email]);
  const references = Array.from({ length: 66_000 }, (_, i) => `<${i.toString(36)}@b>`).join(" ");
  const source = Buffer.from(`From: ${email}\r\nSubject: Re: Pytanie\r\nMessage-ID: <x.${tag()}@b.pl>\r\nIn-Reply-To: ${sent[0].messageId}\r\nReferences: ${references}\r\n\r\nTak\r\n`);
  expect(await pollMailbox(boxId, fakeInbox([{ from: email, source }]).fetcher)).toBe(1);
  expect(await db.select({ verified: reply.verified }).from(reply).where(eq(reply.fromEmail, email))).toEqual([{ verified: true }]);
  expect(await skippedMessages(boxId)).toBe(0);
});

describe("a mailbox that cannot be read", () => {
  it("keeps count of failed polls until one gets further, and of messages left out", async () => {
    const { boxId: box } = await sentCampaign([`liczba.${tag()}@example.com`]);
    const state = async () => (await db.select({ failures: mailbox.repliesFailures, uid: mailbox.imapLastUid }).from(mailbox).where(eq(mailbox.id, box)))[0];
    const down = (code: string): Fetcher => async () => Promise.reject(Object.assign(new Error("x"), { code }));
    // As a refused connection and our own deadline are called.
    for (const [n, code] of [[1, "ECONNREFUSED"], [2, "ETIMEDOUT"]] as const) {
      await expect(pollMailbox(box, down(code))).rejects.toThrow();
      expect((await state()).failures).toBe(n);
    }
    // The database, not the mailbox.
    await expect(pollMailbox(box, down("57P01"))).rejects.toThrow();
    expect((await state()).failures).toBe(2);
    await pollMailbox(box, async (_box, _cursor, _filter, handlers) => {
      for (const uid of [5, 5]) await handlers.skipped("1", uid, "NoConnection");
      await handlers.progress("1", 5);
    });
    expect(await state()).toEqual({ failures: 0, uid: 5 });
    expect(await skippedMessages(box)).toBe(1);
  });

  it.each(["Connection terminated unexpectedly", "timeout exceeded when trying to connect"])("a database that goes away while an answer is stored loses nothing: %s", async (message) => {
    const email = `zerwane.${tag()}@example.com`;
    const { boxId } = await sentCampaign([email]);
    const { fetcher } = fakeInbox([{ from: email, source: await raw({ from: email, to: "x@y", subject: "Re: Pytanie", text: "Proszę mnie usunąć" }) }]);
    const store = vi.spyOn(db, "transaction").mockRejectedValueOnce(new Error("Failed query", { cause: new Error(message) }));
    await expect(pollMailbox(boxId, fetcher)).rejects.toThrow();
    store.mockRestore();
    expect((await db.select({ failures: mailbox.repliesFailures, uid: mailbox.imapLastUid }).from(mailbox).where(eq(mailbox.id, boxId)))[0]).toEqual({ failures: 0, uid: null });
    expect(await skippedMessages(boxId)).toBe(0);
    expect(await pollMailbox(boxId, fetcher)).toBe(1);
  });

  it("shows as not read after three failures, or an hour without any poll", async () => {
    const { boxId: box } = await sentCampaign([`cisza.${tag()}@example.com`]);
    const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);
    const shown = async () => {
      const [one, broken, working] = await Promise.all([getMailbox(box), listMailboxes({ state: "broken" }), listMailboxes({ state: "working" })]);
      expect([broken, working].map((list) => list.some((m) => m.id === box))).toEqual([one?.unread, !one?.unread]);
      return one?.unread;
    };
    const set = (values: Partial<typeof mailbox.$inferInsert>) => db.update(mailbox).set(values).where(eq(mailbox.id, box));
    // The first message has just left: no poll yet is no failure.
    expect(await shown()).toBe(false);
    await db.update(sentMessage).set({ sentAt: ago(70) }).where(eq(sentMessage.mailboxId, box));
    expect(await shown()).toBe(true);
    await set({ repliesCheckedAt: ago(5) });
    expect(await shown()).toBe(false);
    await set({ repliesFailures: 3 });
    expect(await shown()).toBe(true);
    await set({ repliesFailures: 0, repliesCheckedAt: ago(70) });
    expect(await shown()).toBe(true);
  });

  it("one line of a run counts what was due, read, failed and left out, or says why there was nothing", async () => {
    const { boxId: bad } = await sentCampaign([`zla.${tag()}@example.com`]);
    const { boxId: odd } = await sentCampaign([`dziwna.${tag()}@example.com`]);
    const run = await pollAllMailboxes(async (box, _cursor, _filter, handlers) => {
      if (box.id === bad) throw new Error("x");
      if (box.id === odd) await handlers.skipped("1", 1, "x");
    }, async () => ({ ok: false, error: "ai_not_configured" }));
    const { due, read, failed, leftOut } = run.providers.generic ?? { due: 0, read: 0, failed: 0, leftOut: 0 };
    expect({ failed, leftOut, sum: read + failed }).toEqual({ failed: 1, leftOut: 1, sum: due });
    expect(pollLine({ mailboxes: 3, working: 2, providers: { gmail: { due: 1, read: 1, failed: 0, leftOut: 0, strayBounces: 3 }, microsoft: { due: 1, read: 0, failed: 1, leftOut: 2, strayBounces: 0 } }, stored: 4, classified: 5 })).toBe("gmail due 1, read 1, failed 0, left out 0, bounces without our message 3; microsoft due 1, read 0, failed 1, left out 2, bounces without our message 0; stored 4, classified 5");
    const nothing = { providers: {}, stored: 0, classified: 0 };
    expect(pollLine({ mailboxes: 0, working: 0, ...nothing })).toBe("nothing to read, no mailboxes; stored 0, classified 0");
    expect(pollLine({ mailboxes: 2, working: 0, ...nothing })).toContain("none of 2 has status ok");
    expect(pollLine({ mailboxes: 2, working: 1, ...nothing })).toContain("none of 1 working ones has sent mail");
  });
});
