import { randomBytes, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { apiKey, brandSender, contact, mailingList, mailLink, newsletter, outgoingMail, sendingDomain, seriesRun, subscription } from "@/db/schema";
import { createKey } from "@/lib/connect/keys";
import { eventApi } from "@/lib/connect/mail";
import { db } from "@/lib/db";
import { decryptSecret } from "@/lib/secrets";
import { type OutgoingMail, unsubscribe, unsubscribeLinkFor } from "@/lib/sending";
import { createMember } from "@/lib/team";
import { unsubscribeToken } from "@/lib/unsubscribe-token";
import { DEFAULT_LOOK } from "./brand-look";
import { deleteBrand, saveBrand, saveSender } from "./brands";
import { createNewsletter, getNewsletter, saveNewsletter, startNewsletter } from "./newsletters";
import { type Payload, payloadAad } from "./queue";
import { saveSegment } from "./segments";
import { runMailingTick } from "./send";
import { addMessage, createSeries, deleteSeries, getSeries, newestChange, pauseSeries, removeMessage, setDelay, startSeries, type Trigger } from "./series";
import { addSubscribers, confirmSignup, createMailingList, deleteMailingList, requestSignup } from "./subscribers";
import { saveTemplate } from "./templates";

vi.mock("@/lib/mailboxes", async (original) => ({ ...(await original<object>()), checkDomainSoon: () => {} }));
const tag = () => randomBytes(4).toString("hex");
const yes = async () => true;
const dns = async (domains: Iterable<string>) => new Map([...domains].map((d) => [d, true]));
const address = () => `osoba.${tag()}@klient.example`;
const text = (words: string, href?: string) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: words, ...(href && { marks: [{ type: "link", attrs: { href } }] }) }] }] });
let actor: string;

async function setUp() {
  const brand = await saveBrand(actor, null, { name: `Series ${tag()}`, website: null, logoId: null, look: DEFAULT_LOOK, locale: "pl", company: "Morze sp. z o.o.", address: "Gdańsk", privacyUrl: null, linkDomains: [] });
  if (!brand.ok) throw new Error(brand.error);
  for (const stream of ["marketing", "transactional"] as const) {
    const saved = await saveSender({ id: actor, sessionId: "x" }, brand.id, stream, { fromName: "Morze", fromEmail: `news@${tag()}.example.test`, replyTo: null, smtp: { host: "smtp.example.test", port: 587 }, username: "u", password: "p", perMinute: 600, dailyLimit: 1000 }, async () => null, yes);
    if (!saved.ok) throw new Error(saved.error);
  }
  const ok = { status: "ok" };
  const [sender] = await db.update(brandSender).set({ imapHost: "imap.example.test", imapPort: 993, imapUsername: "u", imapPassword: "x", returnsSince: new Date(), returnsReadAt: new Date() }).where(and(eq(brandSender.brandId, brand.id), eq(brandSender.stream, "marketing"))).returning();
  await db.update(sendingDomain).set({ dnsCheck: { spf: ok, dkim: ok, dmarc: ok } as never }).where(eq(sendingDomain.id, sender.domainId));
  const list = await createMailingList(actor, brand.id, "Nowości", yes);
  const template = await saveTemplate(actor, { brandId: brand.id, kind: "marketing" }, { name: "T", key: null, values: [], subject: "Pierwsza", preheader: "", doc: text("Oferta", "https://sklep.example/a") }, yes);
  if (!list.ok || !template.ok) throw new Error("set-up");
  await db.update(mailingList).set({ formEnabled: true, consentText: "Chcę nowości" }).where(eq(mailingList.id, list.id));
  return { brandId: brand.id, senderId: sender.id, listId: list.id, templateId: template.id };
}
type Set = Awaited<ReturnType<typeof setUp>>;
/** A series of two messages: at once, then an hour later. */
async function seriesOf(set: Set, on: Trigger = { trigger: "subscribed", listId: set.listId }) {
  const made = await createSeries(actor, set.brandId, "Powitanie", on, yes);
  if (!made.ok) throw new Error(made.error);
  for (const [i, delay] of [0, 60].entries()) expect((await addMessage(actor, made.id, set.templateId, delay, i, yes)).ok).toBe(true);
  // The same press again.
  expect(await addMessage(actor, made.id, set.templateId, 60, 1, yes)).toEqual({ ok: false, error: "changed_meanwhile" });
  const [, second] = (await getSeries(made.id))!.messages;
  await db.update(newsletter).set({ subject: "Druga" }).where(eq(newsletter.id, second.id));
  return made.id;
}
const turnOn = async (id: string) => {
  const row = (await getSeries(id))!;
  return startSeries(actor, id, newestChange(row, row.messages), yes);
};
const signUp = async (listId: string, email = address()) => {
  expect(await db.transaction((tx) => requestSignup(tx, listId, { email, firstName: "Ola" }))).toEqual({ ok: true });
  const mails = (await db.select().from(outgoingMail).where(eq(outgoingMail.kind, "confirmation"))).filter((r) => r.payload).map((r) => JSON.parse(decryptSecret(r.payload as string, payloadAad(r.id))) as Payload);
  const token = /\/s\/confirm\/([\w-]{43})/.exec(mails.find((m) => m.to === email)?.text ?? "")?.[1] ?? "";
  expect(await confirmSignup(token)).toEqual({ ok: true });
  await db.delete(outgoingMail).where(eq(outgoingMail.kind, "confirmation"));
  return email;
};
const box = () => {
  const seen: OutgoingMail[] = [];
  return { seen, tick: () => runMailingTick(async (mail) => (seen.push(mail), { ok: true })), got: (email: string) => seen.filter((m) => m.to.address === email).map((m) => m.message.subject) };
};
const idOf = async (email: string) => (await db.select({ id: contact.id }).from(contact).where(eq(contact.email, email)))[0].id;
/** As if the person's last message had gone out that long ago. */
const sentAgo = async (email: string, minutes: number) => {
  const at = new Date(Date.now() - minutes * 60_000);
  await db.update(outgoingMail).set({ acceptedAt: at, attemptedAt: at }).where(and(eq(outgoingMail.toEmail, email), eq(outgoingMail.status, "sent")));
  // The time to the next message is counted again.
  await db.update(seriesRun).set({ nextAt: null }).where(eq(seriesRun.contactId, await idOf(email)));
};
const runOf = async (id: string, email: string) => (await db.select().from(seriesRun).where(and(eq(seriesRun.seriesId, id), eq(seriesRun.contactId, await idOf(email)))))[0];

beforeAll(async () => {
  process.env.BETTER_AUTH_URL ??= "http://localhost:3000";
  const created = await createMember(`series.${tag()}@db-test.example`, "Actor", "db-test-password-1234");
  if (!created.ok) throw new Error(created.error);
  actor = created.userId;
});
beforeEach(() => db.delete(outgoingMail).then(() => undefined));
afterAll(async () => {
  await db.delete(outgoingMail);
  await db.$client.end();
});

it("a welcome series starts with somebody's own sign-up while it is on, one message after another, once", async () => {
  const set = await setUp();
  const id = await seriesOf(set);
  const { tick, got } = box();
  const early = await signUp(set.listId);
  expect(await startSeries(actor, id, new Date(0), yes)).toEqual({ ok: false, error: "newsletter_changed" });
  expect(await turnOn(id)).toEqual({ ok: true });
  const email = await signUp(set.listId);
  const imported = address();
  await addSubscribers(actor, set.listId, "import", [{ email: imported, firstName: null, lastName: null }], { at: new Date(), text: "Zgoda" }, yes, dns);
  await Promise.all([tick(), tick()]);
  await tick();
  expect([got(email), got(early), got(imported)]).toEqual([["Pierwsza"], [], []]);
  // Not a minute before its time.
  await sentAgo(email, 58);
  await tick();
  expect(got(email)).toEqual(["Pierwsza"]);
  await sentAgo(email, 61);
  await tick();
  expect(got(email)).toEqual(["Pierwsza", "Druga"]);
  await tick();
  expect((await runOf(id, email)).status).toBe("finished");
  // Leaving and coming back does not start it again.
  await unsubscribe(unsubscribeToken(await unsubscribeLinkFor(await idOf(email), email)));
  await signUp(set.listId, email);
  await tick();
  expect(got(email)).toHaveLength(2);
  expect((await getSeries(id))!.people).toEqual({ active: 0, finished: 1, stopped: 0 });
});

it("an unsubscribe ends it at once", async () => {
  const set = await setUp();
  const id = await seriesOf(set);
  await turnOn(id);
  const email = await signUp(set.listId);
  const { tick, got } = box();
  await tick();
  await unsubscribe(unsubscribeToken(await unsubscribeLinkFor(await idOf(email), email)));
  await sentAgo(email, 120);
  await tick();
  await tick();
  expect(got(email)).toEqual(["Pierwsza"]);
  expect((await runOf(id, email)).status).toBe("stopped");
});

it("paused, nothing goes out; changed and on again, it goes on with the new text, and links in mail already sent keep their places", async () => {
  const set = await setUp();
  const id = await seriesOf(set);
  await turnOn(id);
  const [first, second] = (await getSeries(id))!.messages;
  const early = await signUp(set.listId);
  const { tick, got } = box();
  await tick();
  // What is on does not change under those who are on their way.
  expect(await saveNewsletter(first.id, { ...first, listIds: [], segmentId: null, test: null }, yes)).toEqual({ ok: false, error: "newsletter_not_draft" });
  expect(await setDelay(id, second.id, 0, yes)).toEqual({ ok: false, error: "series_is_on" });
  const waiting = await signUp(set.listId);
  expect(await pauseSeries(actor, id, yes)).toEqual({ ok: true });
  const late = await signUp(set.listId);
  // Another sender while it was paused: what waits goes out through that one.
  await db.update(outgoingMail).set({ senderId: null }).where(eq(outgoingMail.newsletterId, first.id));
  await sentAgo(early, 120);
  await tick();
  expect([got(early), got(waiting), got(late)]).toEqual([["Pierwsza"], [], []]);
  // Who gets something the moment it is on again.
  const { due } = (await getSeries(id))!;
  expect([due.people, due.since!.getTime() < Date.now() - 30 * 60_000]).toEqual([2, true]);
  expect(await removeMessage(id, second.id, yes)).toEqual({ ok: false, error: "series_was_on" });
  expect(await deleteSeries(id, yes)).toEqual({ ok: false, error: "series_was_on" });
  expect(await saveNewsletter(first.id, { ...first, subject: "Nowa pierwsza", doc: text("Inna", "https://sklep.example/b"), listIds: [], segmentId: null, test: null }, yes)).toEqual({ ok: true });
  expect(await turnOn(id)).toEqual({ ok: true });
  await tick();
  expect([got(early), got(waiting), got(late)]).toEqual([["Pierwsza", "Druga"], ["Nowa pierwsza"], []]);
  expect((await db.select().from(mailLink).where(eq(mailLink.newsletterId, first.id)).orderBy(mailLink.position)).map((l) => l.url)).toEqual(["https://sklep.example/a", "https://sklep.example/b"]);
});

it("a new time counts for those who wait already, and somebody who was on the list all the time starts nothing", async () => {
  const set = await setUp();
  const id = await seriesOf(set);
  const old = await signUp(set.listId);
  await turnOn(id);
  await signUp(set.listId, old);
  const email = await signUp(set.listId);
  const { tick, got } = box();
  await tick();
  await sentAgo(email, 30);
  await tick();
  await pauseSeries(actor, id, yes);
  const [, second] = (await getSeries(id))!.messages;
  expect(await setDelay(id, second.id, 1440, yes)).toEqual({ ok: true });
  await turnOn(id);
  expect((await runOf(id, email)).nextAt!.getTime()).toBeGreaterThan(Date.now() + 23 * 3_600_000);
  await pauseSeries(actor, id, yes);
  expect(await setDelay(id, second.id, 20, yes)).toEqual({ ok: false, error: "series_delay_short" });
  await setDelay(id, second.id, 60, yes);
  await turnOn(id);
  await sentAgo(email, 61);
  await tick();
  expect([got(email), got(old)]).toEqual([["Pierwsza", "Druga"], []]);
});

it("what waited for somebody who left does not go out after they sign up again", async () => {
  const set = await setUp();
  const id = await seriesOf(set);
  await turnOn(id);
  const email = await signUp(set.listId);
  await db.update(brandSender).set({ status: "auth_failed", checkedAt: new Date() }).where(eq(brandSender.id, set.senderId));
  const { tick, got } = box();
  await tick();
  await unsubscribe(unsubscribeToken(await unsubscribeLinkFor(await idOf(email), email)));
  await tick();
  await signUp(set.listId, email);
  await db.update(brandSender).set({ status: "ok" }).where(eq(brandSender.id, set.senderId));
  await tick();
  expect(got(email)).toEqual([]);
});

it("a sender that stood still does not send two messages at once", async () => {
  const set = await setUp();
  const id = await seriesOf(set);
  await turnOn(id);
  const email = await signUp(set.listId);
  await db.update(brandSender).set({ status: "connection_failed", checkedAt: new Date() }).where(eq(brandSender.id, set.senderId));
  const { tick, got } = box();
  await tick();
  await db.update(seriesRun).set({ createdAt: new Date(Date.now() - 86_400_000) }).where(eq(seriesRun.seriesId, id));
  await db.update(brandSender).set({ status: "ok" }).where(eq(brandSender.id, set.senderId));
  await tick();
  await tick();
  expect(got(email)).toEqual(["Pierwsza"]);
});

it("an event from a site starts its series for an active subscriber of the brand, and says the same about everybody", async () => {
  const [set, other] = [await setUp(), await setUp()];
  const id = await seriesOf(set, { trigger: "event", event: "order-placed" });
  await turnOn(id);
  const made = await createKey(actor, "", { name: `Site ${tag()}`, scopes: ["mail:send"], days: 90, brandId: set.brandId }, yes);
  if (!made.ok) throw new Error(made.error);
  const report = async (name: string, email: string) => {
    const response = await eventApi.handle(new Request("http://localhost/api/v1/events", { method: "POST", headers: { authorization: `Bearer ${made.key}`, "idempotency-key": randomUUID() }, body: JSON.stringify({ name, email }) }));
    return [response.status, await response.json()];
  };
  const person = async (listId: string) => {
    const email = address();
    await addSubscribers(actor, listId, "import", [{ email, firstName: null, lastName: null }], { at: new Date(), text: "Zgoda" }, yes, dns);
    return email;
  };
  const [email, foreign, gone] = [await person(set.listId), await person(other.listId), await person(set.listId)];
  await db.update(subscription).set({ status: "unsubscribed", unsubscribedAt: new Date() }).where(eq(subscription.contactId, await idOf(gone)));
  for (const who of [email, email, foreign, gone, address()]) expect(await report("order-placed", who)).toEqual([201, { accepted: true }]);
  expect(await report("something-else", email)).toEqual([201, { accepted: true }]);
  expect((await report("Order placed", email))[0]).toBe(400);
  const { seen, tick, got } = box();
  await tick();
  expect([seen.length, got(email)]).toEqual([1, ["Pierwsza"]]);
  await db.delete(apiKey).where(eq(apiKey.brandId, set.brandId));
});

it("a list a series waits for stays; a brand goes with a paused series and a draft for a segment, not with a series that is on", async () => {
  const set = await setUp();
  const id = await seriesOf(set);
  expect(await deleteMailingList(actor, set.listId, yes)).toEqual({ ok: false, error: "list_in_series" });
  await turnOn(id);
  expect(await deleteBrand(actor, set.brandId)).toEqual({ ok: false, error: "newsletter_on_its_way" });
  await pauseSeries(actor, id, yes);
  const draft = await createNewsletter(actor, { templateId: set.templateId }, "Dla segmentu", yes);
  const segment = await saveSegment(actor, { brandId: set.brandId }, { name: "S", rules: [{ kind: "clicked", did: true, days: 1 }] }, yes);
  if (!draft.ok || !segment.ok) throw new Error("set-up");
  const row = (await getNewsletter(draft.id))!;
  expect(await saveNewsletter(draft.id, { ...row, segmentId: segment.id, test: null }, yes)).toEqual({ ok: true });
  // A message of a series is started by the series only.
  const [message] = (await getSeries(id))!.messages;
  expect(await startNewsletter(actor, message.id, { recipients: 0, savedAt: message.updatedAt, at: null }, yes)).toEqual({ ok: false, error: "newsletter_not_draft" });
  expect(await deleteBrand(actor, set.brandId)).toEqual({ ok: true });
  expect(await getSeries(id)).toBeNull();
});
