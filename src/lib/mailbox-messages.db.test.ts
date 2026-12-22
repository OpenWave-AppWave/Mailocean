import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { campaignContact, memberMessage, reply, sentMessage, warmupMessage } from "@/db/schema";
import { createCampaign } from "@/lib/campaigns";
import { createContact } from "@/lib/contacts";
import { db } from "@/lib/db";
import { mailboxMessages, type MessageFilter } from "@/lib/mailbox-messages";
import { connectMailbox } from "@/lib/mailboxes";
import { createMember } from "@/lib/team";
import { signedIn } from "@/test/signed-in";

const tag = () => randomBytes(4).toString("hex");
const MIN = 60_000;
const now = new Date();
const ago = (ms: number) => new Date(now.getTime() - ms);
const filter = (f: Partial<MessageFilter> = {}): MessageFilter => ({ days: 30, page: 1, ...f });
let actor: string;

async function newMailbox() {
  const result = await connectMailbox(
    await signedIn(actor),
    {
      email: `messages.${tag()}@${tag()}.example`,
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

const warmup = (from: string, to: string, at: Date, extra: Partial<typeof warmupMessage.$inferInsert> = {}) => ({
  fromMailboxId: from,
  toMailboxId: to,
  messageId: `<w.${tag()}@test>`,
  subject: "Warm-up",
  status: "sent" as const,
  sentAt: at,
  ...extra,
});

let box: string;
let peer: string;
let contactId: string;
let campaignId: string;
let replyId: string;
let arrivalId: string;

beforeAll(async () => {
  const created = await createMember(`messages-actor.${tag()}@db-test.example`, "Actor", "db-test-password-1234");
  if (!created.ok) throw new Error(created.error);
  actor = created.userId;
  [box, peer] = [await newMailbox(), await newMailbox()];
  const person = await createContact(actor, { email: `lead.${tag()}@${tag()}.example` }, async (d) => new Map([...d].map((x) => [x, true])));
  const camp = await createCampaign(actor, `Messages ${tag()}`, null);
  if (!person.ok || !camp.ok) throw new Error("setup");
  [contactId, campaignId] = [person.id, camp.id];
  const [enrolment] = await db.insert(campaignContact).values({ campaignId, contactId, mailboxId: box }).returning({ id: campaignContact.id });
  const step = (index: number, at: Date, status: "sent" | "failed", mailboxId = box) => ({
    campaignContactId: enrolment.id,
    campaignId,
    contactId,
    mailboxId,
    stepIndex: index,
    messageId: `<s.${tag()}@test>`,
    subject: `Step ${index} ${status}`,
    body: "secret body",
    status,
    error: status === "failed" ? "smtp_550" : null,
    sentAt: at,
  });
  await db.insert(sentMessage).values([step(0, ago(7 * MIN), "sent"), step(1, ago(6 * MIN), "failed"), step(2, ago(40 * 1440 * MIN), "sent"), step(3, ago(8 * MIN), "sent", peer)]);
  const [r] = await db
    .insert(reply)
    .values([
      { mailboxId: box, contactId, campaignId, messageId: `<r.${tag()}@test>`, fromEmail: "lead@example.test", subject: "Re: Step 0", kind: "reply", category: "interested", receivedAt: ago(4 * MIN) },
      { mailboxId: box, contactId, campaignId, messageId: `<b.${tag()}@test>`, fromEmail: "mailer-daemon@example.test", subject: "Undelivered", kind: "bounce", receivedAt: ago(3 * MIN) },
    ])
    .returning({ id: reply.id });
  replyId = r.id;
  await db.insert(memberMessage).values({ id: randomUUID(), replyId, contactId, mailboxId: box, campaignId, messageId: `<m.${tag()}@test>`, toEmail: "lead@example.test", subject: "Re: Re: Step 0", body: "b", status: "sent", sentAt: ago(5 * MIN) });
  await db.insert(warmupMessage).values(warmup(box, peer, ago(2 * MIN), { placement: "inbox" }));
  const [arrival] = await db.insert(warmupMessage).values(warmup(peer, box, ago(MIN))).returning({ id: warmupMessage.id });
  arrivalId = arrival.id;
  await db.insert(warmupMessage).values(warmup(box, peer, ago(MIN / 2), { parentId: arrivalId, placement: "spam" }));
});

afterAll(async () => {
  await db.$client.end();
});

const kinds = async (mailboxId: string, f?: Partial<MessageFilter>) =>
  (await mailboxMessages(mailboxId, filter(f), now)).rows.map((r) => `${r.direction}:${r.type}:${r.status}`);

describe("mailbox messages", () => {
  it("lists everything the mailbox sent and received, newest first, with links and statuses", async () => {
    const result = await mailboxMessages(box, filter(), now);
    expect(result.total).toBe(8);
    expect(result.rows.map((r) => `${r.direction}:${r.type}:${r.status}`)).toEqual([
      "sent:warmup:spam",
      "received:warmup:waiting",
      "sent:warmup:inbox",
      "received:bounce:received",
      "received:reply:received",
      "sent:answer:sent",
      "sent:campaign:failed",
      "sent:campaign:sent",
    ]);
    const [answer, received, , , replied, hand, failed, sent] = result.rows;
    expect(answer).toMatchObject({ warmupAnswer: true, peerMailboxId: peer, contactId: null });
    expect(received.peerEmail).toMatch(/^messages\./);
    expect(replied).toMatchObject({ category: "interested", conversationId: replyId, contactId, campaignId });
    expect(hand).toMatchObject({ conversationId: replyId, contactId });
    expect(failed).toMatchObject({ error: "smtp_550", subject: "Step 1 failed" });
    expect(sent.contactEmail).toMatch(/^lead\./);
    expect(sent.campaignName).toMatch(/^Messages /);
    expect(sent.at.getTime()).toBe(ago(7 * MIN).getTime());
    expect(Object.keys(sent)).not.toContain("body");
  });

  it("filters by period, warm-up, direction and type", async () => {
    expect((await mailboxMessages(box, filter({ days: 90 }), now)).total).toBe(9);
    expect(await kinds(box, { days: 7 })).toHaveLength(8);
    expect(await kinds(box, { warmup: "hide" })).toEqual(["received:bounce:received", "received:reply:received", "sent:answer:sent", "sent:campaign:failed", "sent:campaign:sent"]);
    expect(await kinds(box, { warmup: "only" })).toEqual(["sent:warmup:spam", "received:warmup:waiting", "sent:warmup:inbox"]);
    expect(await kinds(box, { direction: "received" })).toEqual(["received:warmup:waiting", "received:bounce:received", "received:reply:received"]);
    expect(await kinds(box, { direction: "sent", warmup: "hide" })).toEqual(["sent:answer:sent", "sent:campaign:failed", "sent:campaign:sent"]);
    expect(await kinds(box, { type: "campaign" })).toEqual(["sent:campaign:failed", "sent:campaign:sent"]);
    expect(await kinds(box, { type: "answers" })).toEqual(["sent:answer:sent"]);
    expect(await kinds(box, { type: "replies" })).toEqual(["received:reply:received"]);
    expect(await kinds(box, { type: "bounces" })).toEqual(["received:bounce:received"]);
    expect(await kinds(box, { type: "campaign", direction: "received" })).toEqual([]);
    expect(await kinds(box, { type: "campaign", warmup: "only" })).toEqual([]);
  });

  it("shows another mailbox only its own traffic", async () => {
    expect(await kinds(peer)).toEqual(["received:warmup:spam", "sent:warmup:waiting", "received:warmup:inbox", "sent:campaign:sent"]);
  });

  it("pages through a mixed list without gaps or repeats", async () => {
    const [a, b] = [await newMailbox(), await newMailbox()];
    await db.insert(warmupMessage).values(Array.from({ length: 120 }, (_, i) => (i % 2 ? warmup(a, b, ago(i * MIN)) : warmup(b, a, ago(i * MIN)))));
    const pages = await Promise.all([1, 2, 3].map((page) => mailboxMessages(a, filter({ page }), now)));
    expect(pages.map((p) => [p.total, p.pages, p.page, p.rows.length])).toEqual([
      [120, 3, 1, 50],
      [120, 3, 2, 50],
      [120, 3, 3, 20],
    ]);
    const times = pages.flatMap((p) => p.rows.map((r) => r.at.getTime()));
    expect(times).toEqual(Array.from({ length: 120 }, (_, i) => ago(i * MIN).getTime()));
    // A page past the end shows the last one.
    expect((await mailboxMessages(a, filter({ page: 9 }), now)).page).toBe(3);
  });
});
