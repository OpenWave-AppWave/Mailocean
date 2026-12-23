import { randomBytes, randomUUID } from "node:crypto";
import { eq, isNotNull } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { apiKey, brandSender, outgoingMail } from "@/db/schema";
import { db } from "@/lib/db";
import { addressHash, keepAway } from "@/lib/erased-address";
import { encryptSecret } from "@/lib/secrets";
import type { OutgoingMail, SendOutcome } from "@/lib/sending";
import { createMember } from "@/lib/team";
import { DEFAULT_LOOK } from "./brand-look";
import { saveBrand, saveSender } from "./brands";
import { eraseFromLog, mailLog, mailReference, payloadAad } from "./queue";
import { purgeMail, runMailingTick, sendDueMail } from "./send";

const tag = () => randomBytes(4).toString("hex");
const yes = async () => true;
let actor: string;

async function setUp(limits: { perMinute?: number; dailyLimit?: number } = {}) {
  const brand = await saveBrand(actor, null, { name: `Send ${tag()}`, website: null, logoId: null, look: DEFAULT_LOOK, locale: "pl", company: null, address: null, privacyUrl: null, linkDomains: [] });
  if (!brand.ok) throw new Error(brand.error);
  const saved = await saveSender({ id: actor, sessionId: "x" }, brand.id, "transactional", { fromName: "Sklep", fromEmail: `sklep@${tag()}.example.test`, replyTo: "pomoc@example.test", smtp: { host: "smtp.example.test", port: 587 }, username: "u", password: "p", perMinute: 600, dailyLimit: 1000, ...limits }, async () => null, yes);
  if (!saved.ok) throw new Error(saved.error);
  const [{ id: senderId }] = await db.select({ id: brandSender.id }).from(brandSender).where(eq(brandSender.brandId, brand.id));
  return { brandId: brand.id, senderId };
}
async function queue(to: { brandId: string; senderId: string }, over: Partial<typeof outgoingMail.$inferInsert> = {}) {
  const id = randomUUID();
  const email = `anna.${tag()}@klient.example`;
  const payload = encryptSecret(JSON.stringify({ to: email, name: "Anna", subject: "Zamówienie", html: "<p>Tajna treść</p>", text: "Tajna treść" }), payloadAad(id));
  await db.insert(outgoingMail).values({ id, ...to, toEmail: email, payload, ...over });
  return { id, email };
}
const row = async (id: string) => (await db.select().from(outgoingMail).where(eq(outgoingMail.id, id)))[0];
const says = (outcome: SendOutcome) => {
  const seen: OutgoingMail[] = [];
  return { seen, sender: async (mail: OutgoingMail) => (seen.push(mail), outcome) };
};
const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000);

beforeAll(async () => {
  const created = await createMember(`send-actor.${tag()}@db-test.example`, "Actor", "db-test-password-1234");
  if (!created.ok) throw new Error(created.error);
  actor = created.userId;
});
// Each test sees only its own queue: other files leave rows behind.
beforeEach(() => db.delete(outgoingMail).then(() => undefined));
afterAll(async () => {
  await db.delete(outgoingMail);
  await db.$client.end();
});

it("sends each message once, whole, through the brand's sender, also with three runners at a time", async () => {
  const to = await setUp();
  const mails = await Promise.all(Array.from({ length: 12 }, () => queue(to)));
  const { seen, sender } = says({ ok: true });
  await Promise.all([sendDueMail(sender), sendDueMail(sender), sendDueMail(sender)]);
  expect(seen.map((m) => m.to.address).sort()).toEqual(mails.map((m) => m.email).sort());
  const [first] = seen;
  const { id } = mails.find((m) => m.email === first.to.address)!;
  expect(first).toMatchObject({ smtp: { host: "smtp.example.test", port: 587 }, credentials: { username: "u", password: "p" }, copyToSent: false, from: { name: "Sklep" }, message: { subject: "Zamówienie", text: "Tajna treść", headers: { "X-MailOcean-Ref": mailReference(id), "Reply-To": "pomoc@example.test" } } });
  // Sent: what it said is gone, its Message-ID stays.
  expect(await row(id)).toMatchObject({ status: "sent", error: null, payload: null, messageId: first.message.messageId, attempts: 1 });
  expect(await sendDueMail(sender)).toBe(0);
});

it("keeps to the speed and the daily limit of the sender, whoever asks", async () => {
  const slow = await setUp({ perMinute: 2 });
  for (let i = 0; i < 4; i++) await queue(slow);
  const { seen, sender } = says({ ok: true });
  await Promise.all([sendDueMail(sender), sendDueMail(sender)]);
  expect(seen).toHaveLength(2);
  await db.update(outgoingMail).set({ attemptedAt: minutesAgo(2) }).where(eq(outgoingMail.status, "sent"));
  await sendDueMail(sender);
  expect(seen).toHaveLength(4);

  const few = await setUp({ dailyLimit: 1 });
  await queue(few);
  await queue(few);
  await sendDueMail(sender);
  expect(seen).toHaveLength(5);
  // An address that does not exist counts as well: nobody gets round the limits with made-up ones.
  const guessed = await setUp({ dailyLimit: 1 });
  await queue(guessed);
  await queue(guessed);
  const refused = says({ ok: false, kind: "bounce", code: "smtp_550" });
  await sendDueMail(refused.sender);
  expect(refused.seen).toHaveLength(1);
});

it.each([
  [{ ok: false, kind: "bounce", code: "smtp_550", status: "5.1.1" }, { status: "failed", error: "address_refused", bounce: "hard" }],
  // Refused without a reason, or because the mailbox is full: this message only.
  [{ ok: false, kind: "bounce", code: "smtp_550" }, { status: "failed", error: "address_refused", bounce: "refused" }],
  [{ ok: false, kind: "bounce", code: "smtp_552", status: "5.2.2" }, { status: "failed", error: "address_refused", bounce: "refused" }],
  [{ ok: false, kind: "uncertain", code: "timeout" }, { status: "sent", error: "unconfirmed" }],
] as [SendOutcome, object][])("%o ends the message, which is never tried again", async (outcome, expected) => {
  const { id } = await queue(await setUp());
  const { seen, sender } = says(outcome);
  await sendDueMail(sender);
  expect(await row(id)).toMatchObject({ ...expected, payload: null });
  await runMailingTick(sender);
  expect(seen).toHaveLength(1);
});

it("tries a refused message a few times, later each time", async () => {
  const { id } = await queue(await setUp());
  const { seen, sender } = says({ ok: false, kind: "contact", code: "smtp_451" });
  for (let i = 1; i <= 4; i++) {
    await sendDueMail(sender);
    const { status, nextAttemptAt } = await row(id);
    expect([status, nextAttemptAt.getTime() > Date.now() + 30_000]).toEqual(["queued", true]);
    await db.update(outgoingMail).set({ nextAttemptAt: new Date() }).where(eq(outgoingMail.id, id));
  }
  await sendDueMail(sender);
  expect(await row(id)).toMatchObject({ status: "failed", error: "message_refused", attempts: 5, payload: null });
  expect(seen).toHaveLength(5);
});

it("does not hold a rule of the server, such as refused relaying, against the address", async () => {
  const { id } = await queue(await setUp());
  await sendDueMail(says({ ok: false, kind: "bounce", code: "smtp_550", status: "5.7.1" }).sender);
  expect(await row(id)).toMatchObject({ status: "queued", bounce: null });
});

it("does not send what waits for an address that turned out to be dead", async () => {
  const to = await setUp();
  const first = await queue(to);
  const { seen, sender } = says({ ok: false, kind: "bounce", code: "smtp_550", status: "5.1.1" });
  await sendDueMail(sender);
  const id = randomUUID();
  await db.insert(outgoingMail).values({ id, ...to, toEmail: first.email, payload: encryptSecret(JSON.stringify({ to: first.email, name: "", subject: "s", html: "h", text: "t" }), payloadAad(id)) });
  await sendDueMail(sender);
  expect(seen).toHaveLength(1);
  expect(await row(id)).toMatchObject({ status: "failed", error: "address_refused", payload: null, attemptedAt: null });
});

it("takes an address for dead after two plain refusals a day apart, not after one", async () => {
  const to = await setUp();
  const refuse = says({ ok: false, kind: "bounce", code: "smtp_550" }).sender;
  const first = await queue(to);
  const again = async () => {
    const id = randomUUID();
    await db.insert(outgoingMail).values({ id, ...to, toEmail: first.email, payload: encryptSecret(JSON.stringify({ to: first.email, name: "", subject: "s", html: "h", text: "t" }), payloadAad(id)) });
    await sendDueMail(refuse);
    return (await row(id)).bounce;
  };
  await sendDueMail(refuse);
  expect((await row(first.id)).bounce).toBe("refused");
  expect(await again()).toBe("refused");
  await db.update(outgoingMail).set({ bouncedAt: minutesAgo(25 * 60) }).where(eq(outgoingMail.id, first.id));
  expect(await again()).toBe("hard");
});

it("a row on its way always has its time, so the clean-up finds it", async () => {
  const to = await setUp();
  await expect(queue(to, { status: "sending" })).rejects.toThrow();
});

it("stops at a server that does not answer or refuses the login, without holding up other brands", async () => {
  const [broken, fine] = [await setUp(), await setUp()];
  const waiting = [await queue(broken), await queue(broken)];
  const other = await queue(fine);
  const seen: string[] = [];
  const sender = async (mail: OutgoingMail): Promise<SendOutcome> => {
    seen.push(mail.to.address);
    return mail.to.address === other.email ? { ok: true } : { ok: false, kind: "auth", code: "wrong_password" };
  };
  await sendDueMail(sender);
  expect(seen).toHaveLength(2);
  expect((await row(other.id)).status).toBe("sent");
  for (const { id } of waiting) expect((await row(id)).status).toBe("queued");
  expect((await db.select().from(brandSender).where(eq(brandSender.id, broken.senderId)))[0]).toMatchObject({ status: "auth_failed", statusDetail: "wrong_password" });
  // Nothing goes to a server that refuses us, until somebody or the hourly check finds that it works.
  await db.update(outgoingMail).set({ nextAttemptAt: new Date() }).where(eq(outgoingMail.senderId, broken.senderId));
  expect(await sendDueMail(sender)).toBe(0);
});

it("after a crash repeats only what cannot have gone out, and gives up after a day", async () => {
  const to = await setUp({ perMinute: 1 });
  const [before, after, fresh, old] = [
    await queue(to, { status: "sending", attemptedAt: minutesAgo(11), attempts: 1 }),
    await queue(to, { status: "sending", attemptedAt: minutesAgo(11), attempts: 1, messageId: `<${randomUUID()}@x.example>` }),
    await queue(to, { status: "sending", attemptedAt: minutesAgo(0.5), attempts: 1 }),
    await queue(to, { createdAt: minutesAgo(24 * 60 + 1) }),
  ];
  const { seen, sender } = says({ ok: true });
  // One a minute is taken by the one on its way, so the tick only puts things right.
  await runMailingTick(sender);
  expect(seen).toHaveLength(0);
  expect(await row(before.id)).toMatchObject({ status: "queued" });
  expect(await row(after.id)).toMatchObject({ status: "sent", error: "unconfirmed", payload: null });
  expect((await row(fresh.id)).status).toBe("sending");
  expect(await row(old.id)).toMatchObject({ status: "failed", error: "sender_failed", payload: null });
  await db.update(outgoingMail).set({ createdAt: minutesAgo(91 * 24 * 60) }).where(eq(outgoingMail.id, after.id));
  await purgeMail();
  expect(await row(after.id)).toBeUndefined();
});

it("on a full day still repeats what failed for now, but takes nothing new", async () => {
  const to = await setUp({ dailyLimit: 1 });
  const first = await queue(to, { nextAttemptAt: minutesAgo(5) });
  await sendDueMail(says({ ok: false, kind: "transient", code: "timeout" }).sender);
  const second = await queue(to);
  await db.update(outgoingMail).set({ nextAttemptAt: new Date() });
  const { seen, sender } = says({ ok: true });
  await sendDueMail(sender);
  expect(seen.map((m) => m.to.address)).toEqual([first.email]);
  expect((await row(second.id)).status).toBe("queued");
});

it("does not repeat a message whose key was revoked while it was on its way", async () => {
  const to = await setUp();
  const [key] = await db.insert(apiKey).values({ name: "k", scopes: ["mail:send"], brandId: to.brandId, hash: tag(), last4: "abcd", createdById: actor, revokedAt: new Date() }).returning({ id: apiKey.id });
  const { id } = await queue(to, { keyId: key.id });
  const { seen, sender } = says({ ok: true });
  await sendDueMail(sender);
  await runMailingTick(sender);
  expect(seen).toHaveLength(0);
  expect(await row(id)).toMatchObject({ status: "failed", error: "key_revoked", payload: null });
});

it("stops after three messages in a row that the server did not confirm, and drops the queue of a removed sender", async () => {
  const to = await setUp();
  for (let i = 0; i < 5; i++) await queue(to);
  const { seen, sender } = says({ ok: false, kind: "uncertain", code: "timeout" });
  for (let i = 0; i < 5; i++) await sendDueMail(sender);
  expect(seen).toHaveLength(3);
  expect((await db.select().from(brandSender).where(eq(brandSender.id, to.senderId)))[0]).toMatchObject({ status: "connection_failed", statusDetail: "timeout" });
  await db.delete(brandSender).where(eq(brandSender.id, to.senderId));
  await runMailingTick(sender);
  expect(await db.$count(outgoingMail, eq(outgoingMail.status, "failed"))).toBe(2);
  expect(await db.$count(outgoingMail, isNotNull(outgoingMail.payload))).toBe(0);
});

it("a sender whose password cannot be read stops nobody else", async () => {
  const [broken, fine] = [await setUp(), await setUp()];
  await db.update(brandSender).set({ status: "auth_failed", password: "v1.k.broken.x.y", checkedAt: minutesAgo(61) }).where(eq(brandSender.id, broken.senderId));
  const { id } = await queue(fine);
  await runMailingTick(says({ ok: true }).sender);
  expect((await row(id)).status).toBe("sent");
  await db.delete(brandSender).where(eq(brandSender.id, broken.senderId));
});

it("a message that cannot be read stays for later and does not stop the next run", async () => {
  const { id } = await queue(await setUp(), { payload: "v1.k.broken.x.y" });
  const { seen, sender } = says({ ok: true });
  await sendDueMail(sender);
  expect(seen).toHaveLength(0);
  expect(await row(id)).toMatchObject({ status: "queued", error: "sender_failed" });
});

it("forgets somebody who was erased while their message was on its way in", async () => {
  const { id, email } = await queue(await setUp());
  await keepAway([{ hash: addressHash(email), unsubscribed: false }]);
  await sendDueMail(says({ ok: true }).sender);
  expect(await row(id)).toMatchObject({ status: "sent", toEmail: null });
});

it("shows masked addresses, and an erased one is gone while its message still goes out", async () => {
  const to = await setUp();
  const { id, email } = await queue(to);
  expect((await mailLog({ brandId: to.brandId, page: 1 })).rows.map((r) => r.to)).toEqual(["a…@klient.example"]);
  expect(await eraseFromLog(email, async () => false)).toEqual({ ok: false, error: "unauthorized" });
  expect(await eraseFromLog(email, yes)).toEqual({ ok: true, count: 1 });
  await keepAway([{ hash: addressHash(email), unsubscribed: true }]);
  const { seen, sender } = says({ ok: true });
  await sendDueMail(sender);
  expect(seen.map((m) => m.to.address)).toEqual([email]);
  expect(await row(id)).toMatchObject({ status: "sent", toEmail: null });
});
