import { randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { type MailStream, brandSender, contact, mailingList, outgoingMail, subscription } from "@/db/schema";
import { db } from "@/lib/db";
import type { InboxFilter, InboxHandlers } from "@/lib/mail-connection";
import { resumePlan } from "@/lib/resume-plan";
import type { SendOutcome } from "@/lib/sending";
import { encryptSecret } from "@/lib/secrets";
import { createMember } from "@/lib/team";
import { cpuTimer } from "@/test/cpu-timer";
import { DEFAULT_LOOK } from "./brand-look";
import { deleteReturns, getBrand, saveBrand, saveReturns, saveSender } from "./brands";
import { guardSender, resumeSender } from "./guard";
import { allowAgain, mailReference, payloadAad } from "./queue";
import { applyReport, pollAllReturns, readReport, REPORT_BYTES } from "./returns";
import { sendDueMail } from "./send";

const mails = vi.hoisted(() => [] as { to: string; subject: string }[]);
vi.mock("@/lib/system-mail", async (original) => ({ ...(await original<object>()), sendSystemMail: async (mail: { to: string; subject: string }) => (mails.push(mail), null) }));

const tag = () => randomBytes(4).toString("hex");
const yes = async () => true;
const works = async () => null;
let actor: string;
let email: string;

async function setUp(stream: MailStream = "transactional") {
  const brand = await saveBrand(actor, null, { name: `Returns ${tag()}`, website: null, logoId: null, look: DEFAULT_LOOK, locale: "pl", company: null, address: null, privacyUrl: null, linkDomains: [] });
  if (!brand.ok) throw new Error(brand.error);
  await saveSender({ id: actor, sessionId: "x" }, brand.id, stream, { fromName: "Sklep", fromEmail: `sklep@${tag()}.example.test`, replyTo: null, smtp: { host: "smtp.example.test", port: 587 }, username: "u", password: "p", perMinute: 600, dailyLimit: 1000 }, works, yes);
  const [{ id: senderId }] = await db.select({ id: brandSender.id }).from(brandSender).where(eq(brandSender.brandId, brand.id));
  return { brandId: brand.id, senderId };
}
const returns = (over = {}) => ({ returnEmail: null, imap: { host: "imap.example.test", port: 993 }, username: "zwroty", password: "imap-pass", ...over });
/** `count` messages that went out, the newest first in the answer. */
async function sent(to: { brandId: string; senderId: string }, count: number, over: Partial<typeof outgoingMail.$inferInsert> = {}) {
  const rows = Array.from({ length: count }, (_, i) => ({ id: randomUUID(), ...to, toEmail: `anna@${tag()}.example`, status: "sent" as const, messageId: `<${randomUUID()}@sklep.example.test>`, attemptedAt: new Date(Date.now() - i * 1000), ...over }));
  await db.insert(outgoingMail).values(rows);
  return rows;
}
const row = async (id: string) => (await db.select().from(outgoingMail).where(eq(outgoingMail.id, id)))[0];
const sender = async (id: string) => (await db.select().from(brandSender).where(eq(brandSender.id, id)))[0];

const dsn = (about: string, status = "5.1.1") =>
  `From: Mail Delivery System <MAILER-DAEMON@mx.example>\r\nTo: sklep@example.test\r\nSubject: Undelivered\r\nContent-Type: multipart/report;\r\n\treport-type=delivery-status; boundary=b\r\n\r\n--b\r\n\r\nSorry.\r\n--b\r\nContent-Type: message/delivery-status\r\n\r\nFinal-Recipient: rfc822; x@klient.example\r\nAction: failed\r\nStatus: ${status}\r\n\r\n--b\r\nContent-Type: message/rfc822\r\n\r\n${about}\r\nSubject: Hej\r\n\r\nTajna treść\r\n--b--\r\n`;
const arf = (about: string, type = "abuse") => dsn(about).replace("report-type=delivery-status", 'report-type="feedback-report"').replace("message/delivery-status\r\n\r\n", `message/feedback-report\r\n\r\nFeedback-Type: ${type}\r\n`);
const marked = (id: string) => `X-MailOcean-Ref:\r\n ${mailReference(id)}`;
const report = async (senderId: string, raw: string, at = new Date()) => {
  const read = readReport(raw);
  return read ? applyReport(senderId, read, at) : null;
};

beforeAll(async () => {
  email = `returns-actor.${tag()}@db-test.example`;
  const created = await createMember(email, "Actor", "db-test-password-1234");
  if (!created.ok) throw new Error(created.error);
  actor = created.userId;
});
beforeEach(async () => {
  mails.length = 0;
  await db.delete(outgoingMail);
});
afterAll(async () => {
  await db.delete(outgoingMail);
  await db.delete(brandSender);
  await db.$client.end();
});

it("knows bounces and complaints from other mail", () => {
  const id = randomUUID();
  const own = `<${randomUUID()}@sklep.example.test>`;
  expect(readReport(dsn(marked(id)))).toEqual({ kind: "hard", id, messageId: null });
  for (const [status, kind] of [["5.1.1", "hard"], ["5.1.10", "hard"], ["4.2.2", "soft"], ["4.4.7\r\nDiagnostic-Code: smtp; 450 4.2.1 too fast", "soft"], ["5.7.1", "soft"], ["5.0.0\r\nDiagnostic-Code: smtp; 550 5.7.1 spam", "soft"], ["5.0.0", "refused"], ["5.2.2", "refused"], ["5.4.1", "refused"], ["5.1.351", "refused"], ["5.1.8", "refused"]]) expect(readReport(dsn(marked(id), status))?.kind, status).toBe(kind);
  // Some servers are precise only in the words of the answer.
  expect(readReport(dsn(marked(id), "5.0.0\r\nDiagnostic-Code: smtp; 550\r\n 5.1.1 No such user"))?.kind).toBe("hard");
  // Read receipts and good or late news are reports as well.
  for (const action of ["delivered", "delayed", "relayed"]) expect(readReport(dsn(marked(id)).replace("Action: failed", `Action: ${action}`)), action).toBeNull();
  expect(readReport(dsn(marked(id)).replace("report-type=delivery-status", "report-type=disposition-notification").replace("message/delivery-status", "message/disposition-notification"))).toBeNull();
  expect(readReport(arf(marked(id)))).toMatchObject({ kind: "complaint", id });
  expect(readReport(arf(marked(id), "not-spam"))).toBeNull();
  const plain = (from: string, words: string) => `From: Mail System\r\n <${from}>\r\nSubject: failure\r\n\r\n${words}\r\n\r\nMessage-ID: ${own}\r\n${marked(id)}\r\n\r\nVersion 5.1.1\r\n`;
  expect(readReport(plain("postmaster@mx.example", "550 5.1.1 unknown user"))).toEqual({ kind: "hard", id, messageId: own });
  expect(readReport(plain("postmaster@mx.example", "550 User unknown (192.0.2.55)"))?.kind).toBe("refused");
  expect(readReport(plain("postmaster@mx.example", "mailbox is full, 192.0.5.1.1"))?.kind).toBe("soft");
  for (const from of ['"postmaster@mx.example" <postmaster@mx.example>', "MAILER-DAEMON"]) expect(readReport(`From: ${from}\r\n\r\n550 5.1.1\r\n\r\n${marked(id)}\r\n`)?.kind, from).toBe("hard");
  // Outlook sends a plain mail with the message attached.
  const outlook = (about: string) => `From: <staff@hotmail.com>\r\nContent-Type: multipart/mixed; boundary=b\r\n\r\n--b\r\nContent-Type: message/rfc822\r\n\r\n${about}\r\nSubject: Hej\r\n\r\n--b--\r\n`;
  expect(readReport(outlook(marked(id)))).toMatchObject({ kind: "complaint", id });
  expect(readReport(outlook("X-Other: 1"))).toBeNull();
  // Postgres refuses NUL, and one message must not stop the rest.
  expect(readReport(dsn("Message-ID: <a\u0000@b.example>"))?.messageId).toBeNull();
  expect(readReport(plain("anna@klient.example", "550 5.1.1 unknown user"))).toBeNull();
  // Only the message that came back counts, not what is quoted in it; and no mark somebody made up.
  expect(readReport(dsn(`Message-ID: <reply@biuro.example>\r\nReferences: ${own}`))?.messageId).toBe("<reply@biuro.example>");
  expect(readReport(dsn(`Subject: Fwd\r\n\r\n${marked(id)}\r\nMessage-ID: ${own}`))).toMatchObject({ id: null, messageId: null });
  expect(readReport(dsn(`X-MailOcean-Ref: ${id}.${"A".repeat(43)}`))?.id).toBeNull();
});

it("reads a report about internationalised mail, whose parts have names of their own", () => {
  const id = randomUUID();
  expect(readReport(dsn(marked(id)).replace("message/delivery-status", "message/global-delivery-status").replace("message/rfc822", "message/global-headers"))).toMatchObject({ kind: "hard", id });
  // An id in the words is no code.
  expect(readReport(`From: postmaster@mx.example\r\n\r\nDeferred, id d550b-1.550.gsmtp\r\n\r\n${marked(id)}\r\n`)?.kind).toBe("soft");
});

it("reads the worst report of full size at once", () => {
  for (const line of ["X-MailOcean-Ref: ", "Message-ID: <a@", "<", "from:", "from:\u2028", "from:\r", "a@\u2029", "\r\n ", "\r\n\t", "\r\n", "Status: 5.", "5.1.", "550 5.", "Content-Type: message/rfc822\r\n", "Content-Type: multipart/report\r\n ", "Feedback-Type: "]) {
    const full = line.repeat(Math.ceil(REPORT_BYTES / line.length));
    const took = cpuTimer();
    for (const raw of [dsn(full), arf(full), `From: ${full}`, full, `From: postmaster@mx.example\r\n\r\n${full}`]) readReport(raw);
    expect(took(), JSON.stringify(line)).toBeLessThan(500);
  }
});

it("a report changes the one message it is about, of this sender only", async () => {
  const [ours, theirs] = [await setUp(), await setUp()];
  const [a, b, c] = await sent(ours, 3);
  expect(await report(theirs.senderId, dsn(marked(a.id)))).toBe(false);
  expect(await report(ours.senderId, dsn(marked(randomUUID())))).toBe(false);
  expect(await report(ours.senderId, dsn(marked(a.id)))).toBe(true);
  // Some services put a mark of their own in place of our Message-ID, others drop unknown headers: either is enough.
  expect(await report(ours.senderId, dsn(`Message-ID: ${b.messageId}`, "4.4.1"))).toBe(true);
  expect(await report(ours.senderId, arf(`Message-ID: ${b.messageId}`))).toBe(true);
  expect(await row(a.id)).toMatchObject({ bounce: "hard", complainedAt: null });
  expect(await row(b.id)).toMatchObject({ bounce: "soft", complainedAt: expect.any(Date) });
  expect(await row(c.id)).toMatchObject({ bounce: null, complainedAt: null });
  // A later, milder report does not make a dead address alive.
  await report(ours.senderId, dsn(marked(a.id), "4.2.2"));
  expect((await row(a.id)).bounce).toBe("hard");
  // A member does, also when the mailbox is read from the start once more.
  const before = new Date();
  expect(await allowAgain(a.id, yes)).toEqual({ ok: true });
  await report(ours.senderId, dsn(marked(a.id)), new Date(before.getTime() - 60_000));
  expect((await row(a.id)).bounce).toBe("soft");
  // Written days later: anybody who ever saw the message can do that.
  await report(ours.senderId, dsn(marked(c.id)), new Date(Date.now() + 49 * 3_600_000));
  expect((await row(c.id)).bounce).toBe("soft");
});

const bounce = async (senderId: string, rows: { id: string }[]) => {
  for (const { id } of rows) await report(senderId, dsn(marked(id)));
  await guardSender(senderId);
  return (await sender(senderId)).autoPause;
};

it("stops a newsletter sender above 5% and tells who chose it", async () => {
  const to = await setUp("marketing");
  const rows = await sent(to, 100);
  expect(await bounce(to.senderId, rows.slice(0, 5))).toBeNull();
  expect(await bounce(to.senderId, rows.slice(5, 6))).toMatchObject({ reason: "rate", sent: 100, bounced: 6 });
  expect(mails).toEqual([expect.objectContaining({ to: email, subject: expect.stringContaining((await sender(to.senderId)).fromEmail) })]);
  const seen = (await resumePlan({ kind: "sender", id: to.brandId, stream: "marketing" }))?.seen[0].at as Date;
  expect(await resumeSender(actor, to.brandId, "marketing", new Date(seen.getTime() - 1), yes)).toEqual({ ok: false, error: "changed_meanwhile" });
  expect(await resumeSender(actor, to.brandId, "marketing", seen, async () => false)).toEqual({ ok: false, error: "unauthorized" });
  expect(await resumeSender(actor, to.brandId, "marketing", seen, yes)).toEqual({ ok: true });
  // The count starts afresh.
  expect(await bounce(to.senderId, [])).toBeNull();
});

it("finds the bounces of a fast sender behind the thousands sent since, and lets a healthy sending go on", async () => {
  const to = await setUp("marketing");
  await sent(to, 1500);
  const early = await sent(to, 500, { attemptedAt: new Date(Date.now() - 3_600_000) });
  // One in a hundred, in clusters of three: usual for a list that people signed up to.
  expect(await bounce(to.senderId, early.slice(0, 6).concat(early.slice(100, 109)))).toBeNull();
  expect(await bounce(to.senderId, early.slice(200, 211))).toMatchObject({ reason: "rate", bounced: 26 });
});

it("stops a small newsletter only when more than one in five bounce", async () => {
  const to = await setUp("marketing");
  const rows = await sent(to, 60);
  expect(await bounce(to.senderId, rows.slice(0, 12).map((r, i) => rows[i * 5] ?? r))).toBeNull();
  expect(await bounce(to.senderId, rows.slice(0, 15))).toMatchObject({ reason: "rate" });
});

it("counts a company up to three times, however many of its addresses are reported", async () => {
  const to = await setUp("marketing");
  const rows = await sent(to, 100);
  for (const [i, { id }] of rows.slice(0, 20).entries()) await db.update(outgoingMail).set({ toEmail: `p${i}@firma.example` }).where(eq(outgoingMail.id, id));
  expect(await bounce(to.senderId, rows.slice(0, 20))).toBeNull();
});

it("counts complaints by person: three of a newsletter's thousand are enough, one with many addresses is not", async () => {
  const to = await setUp("marketing");
  const rows = await sent(to, 900);
  const give = (i: number, toEmail: string | null) => db.update(outgoingMail).set({ toEmail }).where(eq(outgoingMail.id, rows[i].id));
  for (const [i, address] of ["jan+1@gmail.com", "j.an@gmail.com", "a@own.example", "b@own.example", null, null].entries()) await give(i, address);
  for (const i of [0, 1, 2, 3]) await report(to.senderId, arf(marked(rows[i].id)));
  expect(await bounce(to.senderId, [])).toBeNull();
  // Everyone erased counts as one person.
  for (const i of [4, 5]) await report(to.senderId, arf(marked(rows[i].id)));
  expect(await bounce(to.senderId, [])).toMatchObject({ reason: "complaints", sent: 900, bounced: 3 });
});

it("spam reports about transactional mail tell the member, once a week, and stop nothing", async () => {
  const to = await setUp();
  for (const { id } of await sent(to, 5)) await report(to.senderId, arf(marked(id)));
  expect(await bounce(to.senderId, [])).toBeNull();
  await guardSender(to.senderId);
  expect(mails).toEqual([expect.objectContaining({ to: email })]);
});

it("a few made-up addresses do not stop the mail of a shop, more than one in ten do", async () => {
  const to = await setUp();
  const rows = await sent(to, 100);
  expect(await bounce(to.senderId, rows.slice(0, 10))).toBeNull();
  expect(await bounce(to.senderId, rows.slice(10, 11))).toMatchObject({ reason: "rate", sent: 100, bounced: 11 });

  // Stopped: what waits stays, and goes out after a member resumes it.
  const id = randomUUID();
  await db.insert(outgoingMail).values({ id, ...to, toEmail: "z@klient.example", payload: encryptSecret(JSON.stringify({ to: "z@klient.example", name: "", subject: "s", html: "h", text: "t" }), payloadAad(id)) });
  const ok = async (): Promise<SendOutcome> => ({ ok: true });
  await sendDueMail(ok);
  expect((await row(id)).status).toBe("queued");
  await resumeSender(actor, to.brandId, "transactional", (await resumePlan({ kind: "sender", id: to.brandId, stream: "transactional" }))?.seen[0].at as Date, yes);
  await sendDueMail(ok);
  expect((await row(id)).status).toBe("sent");
});

it("takes a returns mailbox only with the member's own password and never sends a stored password elsewhere", async () => {
  const to = await setUp();
  const save = (over = {}, allowed = yes, tester = works as Parameters<typeof saveReturns>[5]) => saveReturns(actor, to.brandId, "transactional", returns(over), allowed, tester);
  expect(await save({}, async () => false)).toEqual({ ok: false, error: "unauthorized" });
  expect(await save({}, yes, async () => "wrong_password")).toEqual({ ok: false, error: "smtp_wrong_password" });
  expect((await sender(to.senderId)).imapHost).toBeNull();
  expect(await save({ returnEmail: "Zwroty@example.test" })).toEqual({ ok: true });
  expect(await save({ password: null, imap: { host: "other.example.test", port: 993 } })).toEqual({ ok: false, error: "smtp_password_required" });
  expect(await save({ password: null, returnEmail: "zwroty@example.test" })).toEqual({ ok: true });
  const [shown] = (await getBrand(to.brandId))!.senders;
  expect(shown).toMatchObject({ returnEmail: "zwroty@example.test", imapHost: "imap.example.test", imapUsername: "zwroty" });
  expect(JSON.stringify(shown)).not.toContain("assword\":\"v1");
  // Bounces go where the member said.
  const id = randomUUID();
  await db.insert(outgoingMail).values({ id, ...to, payload: encryptSecret(JSON.stringify({ to: "z@klient.example", name: "", subject: "s", html: "h", text: "t" }), payloadAad(id)) });
  const seen: unknown[] = [];
  await sendDueMail(async (mail) => (seen.push(mail.returnTo), { ok: true }));
  expect(seen).toEqual(["zwroty@example.test"]);
  expect(await deleteReturns(actor, to.brandId, "transactional", yes)).toEqual({ ok: true });
  expect((await sender(to.senderId)).imapPassword).toBeNull();
});

it("reads the mailbox from where it stopped, and one that fails holds up no other", async () => {
  const [good, bad] = [await setUp(), await setUp()];
  for (const { brandId } of [good, bad]) await saveReturns(actor, brandId, "transactional", returns(), yes, works);
  const [a] = await sent(good, 1);
  const cursors: unknown[] = [];
  const fetcher = async (box: { id: string }, cursor: unknown, filter: InboxFilter, handlers: InboxHandlers) => {
    // Other mail is not even downloaded.
    expect([filter({ from: "anna@klient.example", subject: "", contentType: "text/plain", messageIds: [] }), filter({ from: "x@mx.example", subject: "", contentType: "multipart/report; report-type=feedback-report", messageIds: [] })]).toEqual([0, REPORT_BYTES]);
    if (box.id === bad.senderId) throw Object.assign(new Error("login of zwroty refused"), { authenticationFailed: true });
    if (box.id !== good.senderId) return;
    cursors.push(cursor);
    // One that cannot be stored is passed over.
    const broken = vi.spyOn(db, "select").mockImplementationOnce(() => {
      throw Object.assign(new Error("invalid byte sequence"), { code: "22021" });
    });
    await handlers.message({ uid: 6, uidValidity: "1", source: Buffer.from(dsn(marked(a.id))), receivedAt: null, truncated: false });
    broken.mockRestore();
    await handlers.message({ uid: 7, uidValidity: "1", source: Buffer.from(dsn(marked(a.id))), receivedAt: null, truncated: false });
    await handlers.progress("1", 7);
  };
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  expect((await pollAllReturns(fetcher)).applied).toBe(1);
  expect(JSON.stringify(errors.mock.calls)).not.toContain("zwroty");
  errors.mockRestore();
  expect((await row(a.id)).bounce).toBe("hard");
  expect(await sender(good.senderId)).toMatchObject({ imapUidValidity: "1", imapLastUid: 7, returnsError: null });
  expect((await sender(bad.senderId)).returnsError).toBe("wrong_password");
  await pollAllReturns(fetcher);
  expect(cursors).toEqual([expect.objectContaining({ uidValidity: null, lastUid: null }), expect.objectContaining({ uidValidity: "1", lastUid: 7 })]);
});

it("complaints of people who signed up themselves a moment ago stop nothing", async () => {
  const to = await setUp("marketing");
  const rows = await sent(to, 100);
  const [list] = await db.insert(mailingList).values({ brandId: to.brandId, name: `L ${tag()}` }).returning();
  const signedUp = async (i: number, confirmedAt: Date) => {
    const [who] = await db.insert(contact).values({ email: `fresh${i}.${tag()}@own${i}.example` }).returning();
    await db.insert(subscription).values({ listId: list.id, contactId: who.id, source: "form", consentAt: confirmedAt, consentText: "Tak", confirmedAt });
    await db.update(outgoingMail).set({ contactId: who.id, toEmail: who.email }).where(eq(outgoingMail.id, rows[i].id));
    await report(to.senderId, arf(marked(rows[i].id)));
  };
  for (const i of [0, 1, 2]) await signedUp(i, new Date());
  expect(await bounce(to.senderId, [])).toBeNull();
  for (const i of [3, 4, 5]) await signedUp(i, new Date(Date.now() - 30 * 86_400_000));
  expect(await bounce(to.senderId, [])).toMatchObject({ reason: "complaints", bounced: 3 });
});
