import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { GET, HEAD } from "@/app/c/[token]/route";
import { POST } from "@/app/api/unsubscribe/[token]/route";
import { brand, brandSender, contact, mailClick, newsletter, outgoingMail, type SegmentRule, sendingDomain, subscription, suppression } from "@/db/schema";
import { audienceSize, createCampaign, getReadiness, saveAudience } from "@/lib/campaigns";
import { addToList, allowColdMail, createList, deleteContacts, importChunk, startImport } from "@/lib/contacts";
import { db } from "@/lib/db";
import { addressHash, keepAway } from "@/lib/erased-address";
import { resumePlan } from "@/lib/resume-plan";
import type { OutgoingMail, SendOutcome } from "@/lib/sending";
import { createMember } from "@/lib/team";
import { DEFAULT_LOOK } from "./brand-look";
import { deleteBrand, deleteReturns, deleteSender, saveBrand, saveSender } from "./brands";
import { recordClick } from "./clicks";
import { chooseWinners, createNewsletter, getNewsletter, newsletterReadiness, newsletterResults, pauseNewsletter, resumeBrand, resumeNewsletter, saveNewsletter, startNewsletter, stopBrand, stopNewsletter } from "./newsletters";
import { applyReport, pollAllReturns } from "./returns";
import { deleteSegment, saveSegment, segmentFields, segmentSize } from "./segments";
import { purgeMail, runMailingTick, sendDueMail } from "./send";
import { addSubscribers, createMailingList } from "./subscribers";
import { saveTemplate } from "./templates";

const resume = async (id: string) => expect(await resumeNewsletter(id, (await resumePlan({ kind: "newsletter", id }))?.seen[0].at ?? null, yes)).toEqual({ ok: true });

// The records of these domains are set by hand; a real look-up would overwrite them a moment later.
vi.mock("@/lib/mailboxes", async (original) => ({ ...(await original<object>()), checkDomainSoon: () => {} }));
/** Runs while a message is being made, which asks for erased addresses. */
let meanwhile: (() => Promise<unknown>) | undefined;
vi.mock("@/lib/erased-address", async (original) => {
  const real = await original<typeof import("@/lib/erased-address")>();
  return {
    ...real,
    erasedAmong: async (...args: Parameters<typeof real.erasedAmong>) => {
      const now = meanwhile;
      meanwhile = undefined;
      await now?.();
      return real.erasedAmong(...args);
    },
  };
});
const tag = () => randomBytes(4).toString("hex");
const yes = async () => true;
const dns = async (domains: Iterable<string>) => new Map([...domains].map((d) => [d, true]));
const consent = { at: new Date("2026-12-01T12:00:00Z"), text: "Chcę nowości" };
const link = (text: string, href: string) => ({ type: "paragraph", content: [{ type: "text", text, marks: [{ type: "link", attrs: { href } }] }] });
const doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Cześć {{firstName|tam}}" }] }, link("Oferta", "https://sklep.example/oferta?a=1&b=2"), link("Książki", "https://sklep.example/książki"), link("Dla ciebie", "https://sklep.example/{{firstName|x}}")] };
const says = (outcome: SendOutcome = { ok: true }) => {
  const seen: OutgoingMail[] = [];
  return { seen, sender: async (mail: OutgoingMail) => (seen.push(mail), outcome) };
};
let actor: string;

async function setUp(people = 2) {
  const brand = await saveBrand(actor, null, { name: `News ${tag()}`, website: null, logoId: null, look: DEFAULT_LOOK, locale: "pl", company: "Morze sp. z o.o.", address: "Gdańsk", privacyUrl: null, linkDomains: [] });
  if (!brand.ok) throw new Error(brand.error);
  const saved = await saveSender({ id: actor, sessionId: "x" }, brand.id, "marketing", { fromName: "Morze", fromEmail: `news@${tag()}.example.test`, replyTo: null, smtp: { host: "smtp.example.test", port: 587 }, username: "u", password: "p", perMinute: 600, dailyLimit: 1000 }, async () => null, yes);
  if (!saved.ok) throw new Error(saved.error);
  const [sender] = await db.select().from(brandSender).where(eq(brandSender.brandId, brand.id));
  const ok = { status: "ok" as const };
  await db.update(sendingDomain).set({ dnsCheck: { spf: ok, dkim: ok, dmarc: ok } as never }).where(eq(sendingDomain.id, sender.domainId));
  await db.update(brandSender).set({ imapHost: "imap.example.test", imapPort: 993, imapUsername: "u", imapPassword: "x", returnsSince: new Date(), returnsReadAt: new Date() }).where(eq(brandSender.id, sender.id));
  const list = async (name: string) => {
    const made = await createMailingList(actor, brand.id, name, yes);
    if (!made.ok) throw new Error(made.error);
    return made.id;
  };
  const listId = await list("A");
  const emails = Array.from({ length: people }, (_, i) => `osoba${i}.${tag()}@klient.example`);
  const add = (to: string, who: string[]) => addSubscribers(actor, to, "import", who.map((email) => ({ email, firstName: "Ola", lastName: null })), consent, yes, dns);
  await add(listId, emails);
  const template = await saveTemplate(actor, { brandId: brand.id, kind: "marketing" }, { name: "T", key: null, values: [], subject: "Nowości, {{firstName|hej}}", preheader: "", doc }, yes);
  if (!template.ok) throw new Error(template.error);
  const made = await createNewsletter(actor, { templateId: template.id }, "Styczeń", yes);
  if (!made.ok) throw new Error(made.error);
  return { brandId: brand.id, senderId: sender.id, id: made.id, listId, emails, list, add };
}
const start = async (id: string, recipients: number, at: Date | null = null, savedAt?: Date) => startNewsletter(actor, id, { recipients, at, savedAt: savedAt ?? (await getNewsletter(id))!.updatedAt }, yes);
const statusOf = async (id: string) => (await getNewsletter(id))?.status;
const rows = (id: string) => db.select().from(outgoingMail).where(eq(outgoingMail.newsletterId, id));
const unsubscribeHeader = (mail: OutgoingMail) => new URL((mail.message.headers as Record<string, string>)["List-Unsubscribe"].slice(1, -1));
const oneClick = (url: URL) => POST(new Request(url, { method: "POST", body: "List-Unsubscribe=One-Click" }), { params: Promise.resolve({ token: url.pathname.split("/").at(-1) as string }) });

beforeAll(async () => {
  process.env.BETTER_AUTH_URL ??= "http://localhost:3000";
  const created = await createMember(`newsletter.${tag()}@db-test.example`, "Actor", "db-test-password-1234");
  if (!created.ok) throw new Error(created.error);
  actor = created.userId;
});
// Each test sees only its own queue: other files leave rows behind.
beforeEach(() => db.delete(outgoingMail).then(() => undefined));
afterAll(async () => {
  await db.delete(outgoingMail);
  await db.$client.end();
});

it("goes once to everyone on its lists, with links and headers of their own", async () => {
  const { id, brandId, emails, list, add } = await setUp();
  const second = await list("B");
  const both = [...emails, `trzecia.${tag()}@klient.example`];
  await add(second, both);
  const row = { ...(await getNewsletter(id))!, test: null };
  expect(await saveNewsletter(id, { ...row, listIds: [...row.listIds, second] }, yes)).toEqual({ ok: true });
  // The number the member saw is no longer true.
  expect(await start(id, 2)).toEqual({ ok: false, error: "audience_changed" });
  // Nor is the version, when somebody saved another one since.
  expect(await start(id, 3, null, row.updatedAt)).toEqual({ ok: false, error: "newsletter_changed" });
  expect([await statusOf(id), (await rows(id)).length]).toEqual(["draft", 0]);
  expect(await start(id, 3)).toEqual({ ok: true });
  expect(await start(id, 3)).toEqual({ ok: false, error: "newsletter_not_draft" });
  expect(await saveNewsletter(id, { ...row, subject: "Inny" }, yes)).toEqual({ ok: false, error: "newsletter_not_draft" });
  expect(await deleteBrand(actor, brandId)).toEqual({ ok: false, error: "newsletter_on_its_way" });
  expect(await deleteSender(actor, brandId, "marketing")).toEqual({ ok: false, error: "newsletter_on_its_way" });
  const { seen, sender } = says();
  await Promise.all([sendDueMail(sender), sendDueMail(sender), sendDueMail(sender)]);
  await runMailingTick(sender);
  expect(seen.map((m) => m.to.address).sort()).toEqual(both.sort());
  expect(await statusOf(id)).toBe("sent");
  const [{ message }] = seen;
  expect(message.subject).toBe("Nowości, Ola");
  expect(message.headers).toMatchObject({ "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" });
  // Two counted links; the one made of a value leads where it says. No place is left open.
  expect(new Set(message.html?.match(/\/c\/[\w-]+/g)).size).toBe(2);
  expect(message.html).toContain("https://sklep.example/Ola");
  expect(message.html).not.toMatch(/\{\{/);
  expect(message.text).toContain("https://sklep.example/oferta?a=1&b=2");
});

it("does not start without a sender's DNS records, its returns mailbox or people, or for a stopped brand", async () => {
  const { id, brandId, senderId, listId } = await setUp(1);
  const missing = async () => (await newsletterReadiness(id))?.missing;
  expect(await missing()).toEqual([]);
  await db.update(brandSender).set({ returnsError: "wrong_password" }).where(eq(brandSender.id, senderId));
  expect(await missing()).toEqual(["returns"]);
  await deleteReturns(actor, brandId, "marketing", yes);
  expect([await missing(), await start(id, 1)]).toEqual([["returns"], { ok: false, error: "newsletter_not_ready" }]);
  await stopBrand(actor, brandId, yes);
  await db.update(brandSender).set({ autoPause: { reason: "rate", sent: 100, bounced: 10, at: new Date().toISOString() } as never }).where(eq(brandSender.id, senderId));
  await db.update(subscription).set({ status: "unsubscribed", unsubscribedAt: new Date() }).where(eq(subscription.listId, listId));
  const [{ domainId }] = await db.select({ domainId: brandSender.domainId }).from(brandSender).where(eq(brandSender.id, senderId));
  await db.update(sendingDomain).set({ dnsCheck: { spf: { status: "ok" }, dkim: { status: "ok" }, dmarc: { status: "missing" } } as never }).where(eq(sendingDomain.id, domainId));
  expect(await missing()).toEqual(["people", "senderStopped", "returns", "dns", "brandStopped"]);
  expect(await start(id, 0)).toEqual({ ok: false, error: "newsletter_not_ready" });
});

it("asks about everyone again right before their message", async () => {
  const { id, brandId, emails } = await setUp(6);
  const [gone, blocked, deleted, oldLink, dead, gets] = emails;
  expect(await start(id, 6)).toEqual({ ok: true });
  const person = async (email: string) => (await db.select().from(contact).where(eq(contact.email, email)))[0];
  await db.update(subscription).set({ status: "unsubscribed", unsubscribedAt: new Date() }).where(eq(subscription.contactId, (await person(gone)).id));
  await db.insert(suppression).values({ kind: "email", value: blocked, createdById: actor });
  await deleteContacts(actor, [(await person(deleted)).id], false);
  await keepAway([{ hash: addressHash(oldLink), unsubscribed: true }]);
  await db.insert(outgoingMail).values({ id: randomUUID(), brandId, toEmail: dead, status: "sent", bounce: "hard", bouncedAt: new Date(), attemptedAt: new Date() });
  const { seen, sender } = says();
  await runMailingTick(sender);
  expect(seen.map((m) => m.to.address)).toEqual([gets]);
  expect((await newsletterResults(id)).totals).toMatchObject({ people: 6, sent: 1, skipped: 5, bounced: 0 });
  // From now on the panel knows, too.
  expect((await person(oldLink)).declinedAt).not.toBeNull();
});

it("counts a person's click once and leaves scanners out; the visitor sees the stored address only", async () => {
  const { id, emails } = await setUp(3);
  await start(id, 3);
  const { seen, sender } = says();
  await sendDueMail(sender);
  const all = await rows(id);
  const mail = (email: string) => all.find((r) => r.toEmail === email)!;
  await db.update(outgoingMail).set({ acceptedAt: new Date(Date.now() - 3_600_000) }).where(eq(outgoingMail.newsletterId, id));
  const token = /\/c\/([\w-]+)/.exec(seen.find((m) => m.to.address === emails[0])!.message.html!)![1];
  const open = (given: string) => ({ params: Promise.resolve({ token: given }) });
  const looked = await HEAD(new Request("http://localhost/c/x", { method: "HEAD" }), open(token));
  expect([looked.status, looked.headers.get("location")]).toEqual([302, "https://sklep.example/oferta?a=1&b=2"]);
  expect((await GET(new Request("http://localhost/c/x?url=https://evil.example"), open(`${token.slice(0, -2)}AA`))).status).toBe(404);
  expect(await db.select().from(mailClick).where(eq(mailClick.mailId, mail(emails[0]).id))).toEqual([]);
  await recordClick({ mailId: mail(emails[0]).id, position: 0 });
  await recordClick({ mailId: mail(emails[0]).id, position: 0 });
  // A scanner opens every link at once; another opens one the moment the mail arrives.
  for (const position of [0, 1]) await recordClick({ mailId: mail(emails[1]).id, position });
  await db.insert(mailClick).values({ mailId: mail(emails[2]).id, position: 1, firstAt: new Date(Date.now() - 3_600_000 + 2000), lastAt: new Date(Date.now() - 3_600_000 + 2000) });
  const { totals, links } = await newsletterResults(id);
  expect(totals).toMatchObject({ sent: 3, clicked: 1 });
  expect(links.map((l) => [l.url, l.clicked])).toEqual([["https://sklep.example/oferta?a=1&b=2", 1], ["https://sklep.example/ksi%C4%85%C5%BCki", 0]]);
  // The person comes later, to the same link and to one a scanner had opened among all of them.
  await recordClick({ mailId: mail(emails[2]).id, position: 1 });
  await db.update(mailClick).set({ firstAt: new Date(Date.now() - 1_800_000) }).where(eq(mailClick.mailId, mail(emails[1]).id));
  const later = await newsletterResults(id);
  expect([later.totals.clicked, later.links.map((l) => l.clicked)]).toEqual([3, [2, 2]]);
  await db.update(mailClick).set({ lastAt: new Date(Date.now() - 1_800_000) }).where(and(eq(mailClick.mailId, mail(emails[1]).id), eq(mailClick.position, 0)));
  expect((await newsletterResults(id)).links.map((l) => l.clicked)).toEqual([1, 2]);
});

it("the mail program's own button unsubscribes and shows in the results; another message's number changes nothing", async () => {
  const { id } = await setUp(2);
  await start(id, 2);
  const { seen, sender } = says();
  await sendDueMail(sender);
  const [first, second] = seen;
  const url = unsubscribeHeader(first);
  const forged = new URL(url);
  forged.searchParams.set("m", unsubscribeHeader(second).searchParams.get("m") as string);
  expect((await oneClick(forged)).status).toBe(200);
  expect((await newsletterResults(id)).totals.unsubscribed).toBe(0);
  expect((await oneClick(url)).status).toBe(200);
  expect((await newsletterResults(id)).totals.unsubscribed).toBe(1);
  expect((await db.select().from(suppression).where(eq(suppression.value, first.to.address))).length).toBe(1);
  await oneClick(unsubscribeHeader(second));
  expect((await db.select().from(suppression).where(eq(suppression.value, second.to.address)))[0].newsletter).toBe(true);
});

it("a spam report ends newsletters; one from before a newer sign-up does not", async () => {
  const { id, senderId, listId, emails } = await setUp(2);
  await start(id, 2);
  const { sender } = says();
  await sendDueMail(sender);
  const [first, second] = await rows(id);
  await db.update(subscription).set({ confirmedAt: new Date(Date.now() + 1000) }).where(and(eq(subscription.listId, listId), eq(subscription.contactId, second.contactId!)));
  for (const mail of [first, second]) await applyReport(senderId, { kind: "complaint", id: mail.id, messageId: null }, new Date());
  const active = await db.select({ id: subscription.contactId }).from(subscription).where(and(eq(subscription.listId, listId), eq(subscription.status, "active")));
  expect(active.map((a) => a.id)).toEqual([second.contactId]);
  expect((await newsletterResults(id)).totals.complained).toBe(2);
  // Cold mail stops for both, as after an unsubscribe.
  const blocks = await db.select({ by: suppression.createdById, newsletter: suppression.newsletter }).from(suppression).where(inArray(suppression.value, emails));
  expect(blocks).toEqual(Array(2).fill({ by: null, newsletter: true }));
});

it("what comes back from its server after a stop goes nowhere", async () => {
  const { id } = await setUp(2);
  await start(id, 2);
  const [one, two] = await rows(id);
  await db.update(outgoingMail).set({ nextAttemptAt: new Date(Date.now() + 3_600_000) }).where(eq(outgoingMail.id, two.id));
  await db.update(outgoingMail).set({ status: "sending", attemptedAt: new Date(Date.now() - 3_600_000) }).where(eq(outgoingMail.id, one.id));
  // It was on its way when the member stopped the rest, and then its process died.
  expect(await stopNewsletter(actor, id, yes)).toEqual({ ok: true });
  const { seen, sender } = says();
  await runMailingTick(sender);
  expect([seen.length, (await newsletterResults(id)).totals]).toMatchObject([0, { skipped: 2, waiting: 0 }]);
});

/** A draft with a second subject that `share` percent of the people test for an hour. */
async function withTest(people: number, share: number) {
  const set = await setUp(people);
  // Confirmed, so that nobody waits for a portion.
  await db.update(subscription).set({ confirmedAt: new Date() }).where(eq(subscription.listId, set.listId));
  const row = (await getNewsletter(set.id))!;
  expect(await saveNewsletter(set.id, { ...row, subject: "Pierwszy", test: { subject: "Drugi", share, hours: 1 } }, yes)).toEqual({ ok: true });
  return set;
}
const subjects = (seen: OutgoingMail[]) => seen.map((m) => m.message.subject).sort();

it("two subjects: halves of a part, then the one more people clicked goes to the rest, chosen once", async () => {
  const { id } = await withTest(10, 40);
  await start(id, 10);
  const { seen, sender } = says();
  await runMailingTick(sender);
  expect(subjects(seen)).toEqual(["Drugi", "Drugi", "Pierwszy", "Pierwszy"]);
  expect([await statusOf(id), (await getNewsletter(id))?.winner]).toEqual(["active", null]);
  const tested = (await rows(id)).filter((r) => r.variant === "b");
  const long = new Date(Date.now() - 2 * 3_600_000);
  await db.update(outgoingMail).set({ acceptedAt: long, attemptedAt: long }).where(and(eq(outgoingMail.newsletterId, id), eq(outgoingMail.status, "sent")));
  await recordClick({ mailId: tested[0].id, position: 0 });
  // A paused one chooses nothing.
  await pauseNewsletter(id, yes);
  await runMailingTick(sender);
  expect((await getNewsletter(id))?.winner).toBeNull();
  await resume(id);
  await Promise.all([chooseWinners(), chooseWinners()]);
  expect((await getNewsletter(id))?.winner).toBe("b");
  // More clicks for the other one change nothing any more.
  for (const mail of (await rows(id)).filter((r) => r.variant === "a")) await recordClick({ mailId: mail.id, position: 0 });
  await runMailingTick(sender);
  expect(subjects(seen)).toEqual([...Array(8).fill("Drugi"), "Pierwszy", "Pierwszy"]);
  // The next minute sees that nobody is left.
  await runMailingTick(sender);
  expect(await statusOf(id)).toBe("sent");
  expect((await newsletterResults(id)).test).toEqual({ a: { sent: 2, clicked: 2 }, b: { sent: 2, clicked: 1 }, sure: false });
});

it("two subjects: with equal clicks the first one, also when nobody of the test got a message", async () => {
  const { id, listId } = await withTest(5, 40);
  await start(id, 5);
  const people = (await rows(id)).filter((r) => r.variant).map((r) => r.contactId as string);
  expect(people).toHaveLength(2);
  await db.update(subscription).set({ status: "unsubscribed", unsubscribedAt: new Date() }).where(and(eq(subscription.listId, listId), inArray(subscription.contactId, people)));
  const { seen, sender } = says();
  await runMailingTick(sender);
  await runMailingTick(sender);
  expect(subjects(seen)).toEqual(["Pierwszy", "Pierwszy", "Pierwszy"]);
});

it("two subjects: every newsletter splits the same people in another way, always into halves", async () => {
  const { id } = await withTest(40, 100);
  const copy = await createNewsletter(actor, { copyOf: id }, "Kopia", yes);
  if (!copy.ok) throw new Error(copy.error);
  await start(id, 40);
  await start(copy.id, 40);
  const firsts = async (one: string) => (await rows(one)).filter((r) => r.variant === "a").map((r) => r.contactId).sort();
  const [a, b] = [await firsts(id), await firsts(copy.id)];
  expect([a.length, b.length]).toEqual([20, 20]);
  expect(a).not.toEqual(b);
});

it("a segment narrows who gets a newsletter, by list, day, clicks and fields", async () => {
  const { id, brandId, listId, emails, list, add } = await setUp(4);
  await start(id, 4);
  const { sender } = says();
  await sendDueMail(sender);
  await db.update(outgoingMail).set({ acceptedAt: new Date(Date.now() - 3_600_000) }).where(eq(outgoingMail.newsletterId, id));
  const mails = await rows(id);
  const of = (email: string) => mails.find((m) => m.toEmail === email)!;
  await recordClick({ mailId: of(emails[0]).id, position: 0 });
  await recordClick({ mailId: of(emails[1]).id, position: 0 });
  await db.update(mailClick).set({ firstAt: new Date(Date.now() - 1_800_000), lastAt: new Date(Date.now() - 1_800_000) }).where(eq(mailClick.mailId, of(emails[1]).id));
  await db.update(contact).set({ company: " Morze " }).where(eq(contact.email, emails[0]));
  await db.update(contact).set({ customFields: { miasto: "Gdynia" } }).where(eq(contact.email, emails[2]));
  await db.update(subscription).set({ createdAt: new Date("2026-06-01T12:00:00Z") }).where(eq(subscription.contactId, of(emails[3]).contactId!));
  // Left and came back: that day counts.
  await db.update(subscription).set({ createdAt: new Date("2026-01-01T12:00:00Z"), confirmedAt: new Date() }).where(eq(subscription.contactId, of(emails[2]).contactId!));
  const other = await list("Inna");
  await add(other, [emails[3]]);
  const size = (...rules: SegmentRule[]) => segmentSize(brandId, rules);
  expect(await size({ kind: "clicked", did: true, days: 1 })).toBe(2);
  expect(await size({ kind: "clicked", did: false, days: 1 })).toBe(2);
  expect(await size({ kind: "list", listId: other })).toBe(1);
  expect(await size({ kind: "joined", when: "before", day: "2026-06-02" })).toBe(1);
  expect(await size({ kind: "joined", when: "before", day: "2026-06-01" })).toBe(0);
  expect(await size({ kind: "field", name: "company", value: "morze" })).toBe(1);
  expect(await size({ kind: "field", name: "company", value: "" })).toBe(3);
  expect(await size({ kind: "field", name: "miasto", value: "gdynia" })).toBe(1);
  expect(await size({ kind: "field", name: "x' or true --", value: "1" })).toBe(0);
  expect(await size({ kind: "clicked", did: true, days: 1 }, { kind: "field", name: "company", value: "Morze" })).toBe(1);
  expect(await segmentFields(brandId)).toEqual(["firstName", "lastName", "company", "title", "miasto"]);

  const foreign = await setUp(1);
  expect(await saveSegment(actor, { brandId }, { name: "Obca", rules: [{ kind: "list", listId: foreign.listId }] }, yes)).toEqual({ ok: false, error: "segment_invalid" });
  const saved = await saveSegment(actor, { brandId }, { name: "Klikają", rules: [{ kind: "clicked", did: true, days: 1 }] }, yes);
  if (!saved.ok) throw new Error(saved.error);
  const next = await createNewsletter(actor, { copyOf: id }, "Dla klikających", yes);
  if (!next.ok) throw new Error(next.error);
  const row = { ...(await getNewsletter(next.id))!, listIds: [listId], test: null };
  expect(await saveNewsletter(foreign.id, { ...(await getNewsletter(foreign.id))!, test: null, segmentId: saved.id }, yes)).toEqual({ ok: false, error: "segment_missing" });
  expect(await saveNewsletter(next.id, { ...row, segmentId: saved.id }, yes)).toEqual({ ok: true });
  expect((await newsletterReadiness(next.id))?.recipients).toBe(2);
  // Without it the draft would go to everybody.
  expect(await deleteSegment(saved.id, yes)).toEqual({ ok: false, error: "segment_in_use" });
  // Changed while a member looks at the draft: they confirmed other people.
  const looked = (await getNewsletter(next.id))!.updatedAt;
  await saveSegment(actor, { id: saved.id }, { name: "Klikają", rules: [{ kind: "clicked", did: false, days: 1 }] }, yes);
  expect(await start(next.id, 2, null, looked)).toEqual({ ok: false, error: "newsletter_changed" });
  await saveSegment(actor, { id: saved.id }, { name: "Klikają", rules: [{ kind: "clicked", did: true, days: 1 }] }, yes);
  expect(await start(next.id, 2)).toEqual({ ok: true });
  // Nor once it started: cancelled or copied, it would be a draft for everybody.
  expect(await deleteSegment(saved.id, yes)).toEqual({ ok: false, error: "segment_in_use" });
  expect((await rows(next.id)).map((r) => r.contactId).sort()).toEqual([of(emails[0]).contactId, of(emails[1]).contactId].sort());
});

it("pauses, goes on, stops for good, and a scheduled one becomes a draft again", async () => {
  const { id, brandId } = await setUp(2);
  const { seen, sender } = says();
  await start(id, 2, new Date(Date.now() + 3_600_000));
  await runMailingTick(sender);
  expect([seen.length, await statusOf(id)]).toEqual([0, "active"]);
  expect(await stopNewsletter(actor, id, yes)).toEqual({ ok: true });
  expect([await statusOf(id), (await rows(id)).length]).toEqual(["draft", 0]);
  await start(id, 2);
  await pauseNewsletter(id, yes);
  await runMailingTick(sender);
  expect([seen.length, await statusOf(id)]).toEqual([0, "paused"]);
  await resume(id);
  await stopBrand(actor, brandId, yes);
  await runMailingTick(sender);
  expect(seen.length).toBe(0);
  const plan = await resumePlan({ kind: "brand", id: brandId });
  expect(plan).toMatchObject({ people: 2, from: null });
  await new Promise((done) => setTimeout(done, 5));
  // Stopped again, from another tab.
  await stopBrand(actor, brandId, yes);
  expect(await resumeBrand(actor, brandId, plan?.seen[0].at as Date, yes)).toEqual({ ok: false, error: "changed_meanwhile" });
  expect(await resumeBrand(actor, brandId, (await resumePlan({ kind: "brand", id: brandId }))?.seen[0].at as Date, yes)).toEqual({ ok: true });
  const [one] = await rows(id);
  await db.update(outgoingMail).set({ nextAttemptAt: new Date(Date.now() + 3_600_000) }).where(eq(outgoingMail.id, one.id));
  await runMailingTick(sender);
  expect(seen.length).toBe(1);
  expect(await stopNewsletter(actor, id, yes)).toEqual({ ok: true });
  expect(await stopNewsletter(actor, id, yes)).toEqual({ ok: false, error: "newsletter_not_active" });
  expect((await newsletterResults(id)).totals).toMatchObject({ sent: 1, skipped: 1, waiting: 0 });
});

it("the next portion to addresses the brand never wrote to waits until the returns of the last one were read; confirmed ones do not", async () => {
  const { id, brandId, senderId, listId, emails } = await setUp(4);
  const [{ id: confirmed }] = await db.select({ id: contact.id }).from(contact).where(eq(contact.email, emails[0]));
  await db.update(subscription).set({ confirmedAt: new Date() }).where(and(eq(subscription.listId, listId), eq(subscription.contactId, confirmed)));
  await start(id, 4);
  await db.insert(outgoingMail).values(Array.from({ length: 299 }, () => ({ id: randomUUID(), brandId, senderId, status: "sent" as const, unproven: true, attemptedAt: new Date(Date.now() - 5 * 60_000) })));
  const { seen, sender } = says();
  await sendDueMail(sender);
  expect(seen.length).toBe(2);
  expect(seen.some((m) => m.to.address === emails[0])).toBe(true);
  // An hour later, but the mailbox could not be read since: "we do not know" is not "none came back".
  const before = (minutes: number) => new Date(Date.now() - minutes * 60_000);
  await db.update(outgoingMail).set({ attemptedAt: before(60) }).where(and(eq(outgoingMail.senderId, senderId), eq(outgoingMail.status, "sent")));
  await db.update(brandSender).set({ returnsReadAt: before(65) }).where(eq(brandSender.id, senderId));
  await pollAllReturns(async () => Promise.reject(new Error("down")));
  await sendDueMail(sender);
  expect([seen.length, (await newsletterResults(id)).totals.unheard]).toEqual([2, true]);
  // Only a part of the mailbox was read: the rest may be the bounces.
  await pollAllReturns(async () => false);
  await sendDueMail(sender);
  expect(seen.length).toBe(2);
  await pollAllReturns(async () => true);
  await sendDueMail(sender);
  expect([seen.length, (await newsletterResults(id)).totals.unheard]).toEqual([4, false]);
});

it("a message handed over without an answer is not sent again, and old rows keep their numbers without addresses", async () => {
  const { id } = await setUp(1);
  await start(id, 1);
  await db.update(outgoingMail).set({ status: "sending", messageId: `<${randomUUID()}@x>`, attemptedAt: new Date(Date.now() - 3_600_000), attempts: 1 }).where(eq(outgoingMail.newsletterId, id));
  const { seen, sender } = says();
  await runMailingTick(sender);
  expect([seen.length, await statusOf(id)]).toEqual([0, "sent"]);
  await db.update(outgoingMail).set({ toEmail: "x@y.example", createdAt: new Date(Date.now() - 100 * 86_400_000) }).where(eq(outgoingMail.newsletterId, id));
  await purgeMail();
  expect((await rows(id)).map((r) => [r.status, r.toEmail])).toEqual([["sent", null]]);
});

it("a subscriber is no recipient of cold mail until a member decides it for them", async () => {
  const { emails } = await setUp(3);
  const ids = await Promise.all(emails.map(async (email) => (await db.select({ id: contact.id }).from(contact).where(eq(contact.email, email)))[0].id));
  const list = await createList(actor, `Wszyscy ${tag()}`);
  const campaign = await createCampaign(actor, `Zimna ${tag()}`, null);
  if (!list.ok || !campaign.ok) throw new Error("set-up");
  await addToList(list.id, ids);
  await saveAudience(campaign.id, [list.id], []);
  const state = async () => [await audienceSize(campaign.id), (await getReadiness(campaign.id))?.leftOut];
  expect(await state()).toEqual([0, 3]);
  expect(await allowColdMail(ids[0], actor)).toBe(true);
  expect(await state()).toEqual([1, 2]);
  // The team's own import brings them for cold mail.
  const started = await startImport(actor, { fileName: "leads.csv", listId: list.id });
  if (!started.ok) throw new Error(started.error);
  await importChunk(started.importId, [{ line: 2, email: emails[1] }], actor, dns);
  expect(await state()).toEqual([2, 1]);
  expect((await db.select().from(newsletter).limit(1)).length).toBe(1);
});

it("a stop of the brand, its sender or the newsletter also holds a message that is being made", async () => {
  const { id, brandId, senderId } = await setUp(1);
  await start(id, 1);
  const { seen, sender } = says();
  const pause = { reason: "rate", sent: 100, bounced: 10, at: new Date().toISOString() } as const;
  const ways: [() => Promise<unknown>, () => Promise<unknown>][] = [
    [() => stopBrand(actor, brandId, yes), () => db.update(brand).set({ stoppedAt: null }).where(eq(brand.id, brandId))],
    [() => db.update(brandSender).set({ autoPause: pause }).where(eq(brandSender.id, senderId)), () => db.update(brandSender).set({ autoPause: null }).where(eq(brandSender.id, senderId))],
    [() => pauseNewsletter(id, yes), () => resume(id)],
  ];
  for (const [stop, goOn] of ways) {
    meanwhile = stop;
    await sendDueMail(sender);
    expect(meanwhile).toBeUndefined();
    expect([seen.length, (await rows(id)).map((row) => row.status)]).toEqual([0, ["queued"]]);
    await goOn();
  }
  await sendDueMail(sender);
  expect(seen.length).toBe(1);
});
