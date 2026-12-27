import { randomBytes, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { apiKey, brandSender, campaignContact, contact, erasedAddress, mailingList, outgoingMail, reply, signupRequest, subscription, suppression } from "@/db/schema";
import { subscriberApi } from "@/lib/connect/mail";
import { createKey, listKeys, revokeKey } from "@/lib/connect/keys";
import { addSuppressions, createContact, deleteContacts, updateContact } from "@/lib/contacts";
import { db } from "@/lib/db";
import { addressHash, erasedAmong, keepAway } from "@/lib/erased-address";
import { setReplyCategory } from "@/lib/replies";
import { decryptSecret } from "@/lib/secrets";
import { unsubscribe, unsubscribeLinkFor } from "@/lib/sending";
import { createMember } from "@/lib/team";
import { unsubscribeToken } from "@/lib/unsubscribe-token";
import { DEFAULT_LOOK } from "./brand-look";
import { saveBrand, saveSender } from "./brands";
import { guardSender } from "./guard";
import { enqueue, type Payload, payloadAad } from "./queue";
import { runMailingTick } from "./send";
import { addSubscribers, confirmSignup, createMailingList, deleteMailingList, describeSignup, requestSignup, saveMailingList, subscribeFromSite, subscribers } from "./subscribers";

const tag = () => randomBytes(4).toString("hex");
const yes = async () => true;
vi.mock("@/lib/email-check", async (original) => ({ ...(await original<object>()), checkDomains: async (domains: Iterable<string>) => new Map([...domains].map((d) => [d, !d.startsWith("bad")])) }));
const dns = async (domains: Iterable<string>) => new Map([...domains].map((d) => [d, !d.startsWith("bad")]));
const address = (name = "anna") => `${name}.${tag()}@klient.example`;
const consent = { at: new Date("2026-12-01T12:00:00Z"), text: "Chcę dostawać nowości, formularz przy zamówieniu" };
let actor: string;
let brandId: string;
let list: string;

const add = (email: string, over: { source?: "import" | "member"; listId?: string } = {}) => addSubscribers(actor, over.listId ?? list, over.source ?? "import", [{ email, firstName: "Anna", lastName: null }], consent, yes, dns);
const ask = (email: string, listId = list) => db.transaction((tx) => requestSignup(tx, listId, { email, firstName: "Anna" }));
/** The link in the newest confirmation mail to an address. */
async function tokenFor(email: string) {
  const rows = await db.select().from(outgoingMail).where(and(eq(outgoingMail.kind, "confirmation"), eq(outgoingMail.brandId, brandId)));
  const mails = rows.filter((r) => r.payload).map((r) => ({ at: r.createdAt, ...(JSON.parse(decryptSecret(r.payload as string, payloadAad(r.id))) as Payload) }));
  const [mail] = mails.filter((m) => m.to === email).sort((a, b) => b.at.getTime() - a.at.getTime());
  return /\/s\/confirm\/([\w-]{43})/.exec(mail?.text ?? "")?.[1] ?? "";
}
const signUp = async (email: string, listId = list) => {
  expect(await ask(email, listId)).toEqual({ ok: true });
  expect(await confirmSignup(await tokenFor(email))).toEqual({ ok: true });
};
const gets = async (email: string, listId = list) => (await subscribers(listId, { q: email, page: 1 })).rows[0]?.gets;
const contactId = async (email: string) => (await db.select({ id: contact.id }).from(contact).where(eq(contact.email, email)))[0]?.id;
const clickUnsubscribe = async (email: string) => unsubscribe(unsubscribeToken(await unsubscribeLinkFor((await contactId(email)) as string, email)));

beforeAll(async () => {
  process.env.BETTER_AUTH_URL ??= "http://localhost:3000";
  const created = await createMember(`subscribers.${tag()}@db-test.example`, "Actor", "db-test-password-1234");
  if (!created.ok) throw new Error(created.error);
  actor = created.userId;
  const brand = await saveBrand(actor, null, { name: `Lists ${tag()}`, website: null, logoId: null, look: DEFAULT_LOOK, locale: "pl", company: null, address: null, privacyUrl: "https://example.com/privacy", linkDomains: [] });
  if (!brand.ok) throw new Error(brand.error);
  brandId = brand.id;
  const made = await createMailingList(actor, brandId, "Nowości", yes);
  if (!made.ok) throw new Error(made.error);
  list = made.id;
});
afterAll(async () => {
  await db.delete(outgoingMail);
  await db.$client.end();
});

it("a form becomes public only with the words of the consent, a privacy policy and a sender", async () => {
  const form = { name: "Nowości", formEnabled: true, formTitle: null, formText: null, consentText: "Zgadzam się na newsletter" };
  expect(await saveMailingList(list, { ...form, consentText: null }, yes)).toEqual({ ok: false, error: "form_needs_consent" });
  expect(await saveMailingList(list, form, yes)).toEqual({ ok: false, error: "form_needs_sender" });
  const saved = await saveSender({ id: actor, sessionId: "x" }, brandId, "transactional", { fromName: "Sklep", fromEmail: `sklep@${tag()}.example.test`, replyTo: null, smtp: { host: "smtp.example.test", port: 587 }, username: "u", password: "p", perMinute: 40, dailyLimit: 1000 }, async () => null, yes);
  expect(saved.ok).toBe(true);
  expect(await saveMailingList(list, form, async () => false)).toEqual({ ok: false, error: "unauthorized" });
  expect(await saveMailingList(list, form, yes)).toEqual({ ok: true });
  expect(await createMailingList(actor, brandId, "NOWOŚCI", yes)).toEqual({ ok: false, error: "list_exists" });
});

it("a sign-up leaves nothing behind until its button is pressed, and then exactly one consent", async () => {
  const email = address();
  expect(await ask(email)).toEqual({ ok: true });
  expect(await contactId(email)).toBeUndefined();
  const token = await tokenFor(email);
  // A program that opens every link.
  expect(await describeSignup(token)).toMatchObject({ list: "Nowości", consentText: "Zgadzam się na newsletter" });
  expect(await contactId(email)).toBeUndefined();
  expect(await db.$count(signupRequest, eq(signupRequest.tokenHash, token))).toBe(0);
  expect(await confirmSignup("A".repeat(43))).toEqual({ ok: false });
  // Pressed twice at once.
  expect((await Promise.all([confirmSignup(token), confirmSignup(token)])).map((r) => r.ok).sort()).toEqual([false, true]);
  const { rows } = await subscribers(list, { q: email, page: 1 });
  expect(rows).toEqual([expect.objectContaining({ email, firstName: "Anna", status: "active", gets: true, source: "form", consentText: "Zgadzam się na newsletter", confirmedAt: expect.any(Date), addedBy: null })]);
  expect(await db.$count(signupRequest, eq(signupRequest.email, email))).toBe(0);
});

it("forgets who did not confirm within two days, and asks one address three times an hour at most", async () => {
  const email = address();
  const minuteLater = () => db.update(signupRequest).set({ createdAt: new Date(Date.now() - 120_000) }).where(eq(signupRequest.email, email));
  // Pressed twice at the same moment, and once more: one mail.
  expect(await Promise.all([ask(email), ask(email)])).toEqual([{ ok: true }, { ok: true }]);
  expect(await ask(email)).toEqual({ ok: true });
  expect(await db.$count(outgoingMail, eq(outgoingMail.toEmail, email))).toBe(1);
  await minuteLater();
  expect(await ask(email)).toEqual({ ok: true });
  await minuteLater();
  const earlier = await tokenFor(email);
  expect(await ask(email)).toEqual({ ok: true });
  // Somebody who asks again does not make the first link useless.
  expect(await describeSignup(earlier)).not.toBeNull();
  const other = await createMailingList(actor, brandId, `Druga ${tag()}`, yes);
  if (!other.ok) throw new Error(other.error);
  await saveMailingList(other.id, { name: `Druga ${tag()}`, formEnabled: true, formTitle: null, formText: null, consentText: "Tak" }, yes);
  expect(await ask(email, other.id)).toEqual({ ok: false, error: "too_many_for_recipient" });
  const token = await tokenFor(email);
  const old = new Date(Date.now() - 49 * 3_600_000);
  await db.update(signupRequest).set({ expiresAt: new Date(old.getTime() + 48 * 3_600_000) }).where(eq(signupRequest.email, email));
  await db.update(outgoingMail).set({ createdAt: old, status: "sent", payload: null }).where(eq(outgoingMail.toEmail, email));
  expect(await confirmSignup(token)).toEqual({ ok: false });
  await runMailingTick(async () => ({ ok: true }));
  expect(await db.$count(signupRequest, eq(signupRequest.email, email))).toBe(0);
  expect(await db.$count(outgoingMail, eq(outgoingMail.toEmail, email))).toBe(0);
});

it("adds people with a consent, and says who was left out and why", async () => {
  const [fresh, cold, blocked, erased] = [address("fresh"), address("cold"), address("blocked"), address("erased")];
  const known = await createContact(actor, { email: cold, firstName: "Jan" }, dns);
  await addSuppressions(actor, [{ kind: "email", value: blocked }]);
  await keepAway([{ hash: addressHash(erased), unsubscribed: false }]);
  const people = [fresh, fresh.toUpperCase(), cold, blocked, erased, "nie-adres", `x@bad-${tag()}.example`].map((email) => ({ email, firstName: "Anna", lastName: null }));
  expect(await addSubscribers(actor, list, "import", people, consent, async () => false, dns)).toEqual({ ok: false, error: "unauthorized" });
  expect(await addSubscribers(actor, list, "import", people, consent, yes, dns)).toEqual({ ok: true, added: 3, already: 0, stopped: 2, invalid: 1 });
  expect((await subscribers(list, { q: cold, page: 1 })).rows[0]).toMatchObject({ contactId: known.ok && known.id, firstName: "Jan", consentAt: consent.at, consentText: consent.text, source: "import" });
  // An erased person stays unknown, and an address whose domain takes no mail gets none.
  expect(await contactId(erased)).toBeUndefined();
  expect((await subscribers(list, { status: "stopped", q: "bad-", page: 1 })).total).toBeGreaterThan(0);
  expect(await add(fresh)).toMatchObject({ added: 0, already: 1 });
  // Without a consent there is no way onto a list.
  await expect(db.insert(subscription).values({ listId: list, contactId: (await contactId(cold)) as string, source: "import", consentAt: new Date(), consentText: "" })).rejects.toThrow();
});

it("an unsubscribe ends the newsletters of every brand, whatever brought the person there", async () => {
  const email = address();
  const other = await saveBrand(actor, null, { name: `Other ${tag()}`, website: null, logoId: null, look: DEFAULT_LOOK, locale: "en", company: null, address: null, privacyUrl: null, linkDomains: [] });
  const second = other.ok && (await createMailingList(actor, other.id, "News", yes));
  if (!second || !second.ok) throw new Error("setup");
  await add(email);
  await add(email, { listId: second.id });
  expect(await clickUnsubscribe(email)).toEqual({ ok: true });
  for (const id of [list, second.id]) expect((await subscribers(id, { q: email, page: 1 })).rows[0]).toMatchObject({ status: "unsubscribed", gets: false, unsubscribedAt: expect.any(Date) });
  // Nobody else brings them back: not a file, not a member, not lifting the block, also not to a list they were never on.
  expect(await add(email)).toMatchObject({ added: 0, stopped: 1 });
  await db.delete(suppression).where(eq(suppression.value, email));
  const third = await createMailingList(actor, brandId, `Trzecia ${tag()}`, yes);
  if (!third.ok) throw new Error(third.error);
  for (const listId of [list, third.id]) expect(await add(email, { source: "member", listId })).toMatchObject({ added: 0, stopped: 1 });
  expect(await gets(email)).toBe(false);
});

it("a link from before an erasure still counts for somebody who signed up again", async () => {
  const email = address();
  await add(email);
  const link = unsubscribeToken(await unsubscribeLinkFor((await contactId(email)) as string, email));
  await deleteContacts(actor, [(await contactId(email)) as string], false, undefined, true);
  await signUp(email);
  expect(await gets(email)).toBe(true);
  const other = address("bystander");
  await add(other);
  // The link knows only a hash of the address: from now on it is one to stay away from, and every sender asks for that.
  expect(await unsubscribe(link)).toEqual({ ok: true });
  expect([...(await erasedAmong([email, other]))]).toEqual([email]);
});

it("an answer from before their sign-up does not end it when a later answer gets a category", async () => {
  const email = address();
  await signUp(email);
  const personId = (await contactId(email)) as string;
  const answer = (at: Date, category: "unsubscribe" | null) => ({ contactId: personId, messageId: `<${randomUUID()}@k.example>`, fromEmail: email, subject: "Re", body: "x", kind: "reply" as const, verified: true, receivedAt: at, category });
  await db.insert(reply).values(answer(new Date(Date.now() - 86_400_000), "unsubscribe"));
  const [{ id }] = await db.insert(reply).values(answer(new Date(), null)).returning({ id: reply.id });
  expect((await setReplyCategory(id, "interested")).ok).toBe(true);
  // Cold mail is blocked again, the newsletter goes on.
  expect(await db.$count(suppression, eq(suppression.value, email))).toBe(1);
  expect(await gets(email)).toBe(true);
  // Said now, it ends both.
  await setReplyCategory(id, "unsubscribe");
  expect(await gets(email)).toBe(false);
  const declined = async () => (await db.select().from(contact).where(eq(contact.id, personId)))[0].declinedAt;
  expect(await declined()).not.toBeNull();
  // Taken back, it was never said. What they said with a link stays, whatever becomes of an answer.
  await setReplyCategory(id, "question");
  expect(await declined()).toBeNull();
  await clickUnsubscribe(email);
  await setReplyCategory(id, "unsubscribe");
  await setReplyCategory(id, "question");
  expect(await declined()).not.toBeNull();
  // Also when the answer came first.
  await db.update(contact).set({ declinedAt: null }).where(eq(contact.id, personId));
  await setReplyCategory(id, "unsubscribe");
  await clickUnsubscribe(email);
  await setReplyCategory(id, "question");
  expect(await declined()).not.toBeNull();
});

it("confirming changes nothing that cold mail goes by", async () => {
  const email = address();
  const cold = await createContact(actor, { email, firstName: "Jan" }, dns);
  if (!cold.ok) throw new Error(cold.error);
  await db.update(contact).set({ emailStatus: "invalid" }).where(eq(contact.id, cold.id));
  await signUp(email);
  expect((await db.select().from(contact).where(eq(contact.id, cold.id)))[0]).toMatchObject({ firstName: "Jan", emailStatus: "invalid" });
  // The mail got there, so the newsletters do.
  expect(await gets(email)).toBe(true);
});

it("a stranger's sign-ups cannot stop receipts: made-up addresses hold back sign-ups alone, and only a part of the day is theirs", async () => {
  const made = await saveBrand(actor, null, { name: `Flood ${tag()}`, website: null, logoId: null, look: DEFAULT_LOOK, locale: "pl", company: null, address: null, privacyUrl: "https://example.com/p", linkDomains: [] });
  if (!made.ok) throw new Error(made.error);
  const saved = await saveSender({ id: actor, sessionId: "x" }, made.id, "transactional", { fromName: "Sklep", fromEmail: `sklep@${tag()}.example.test`, replyTo: null, smtp: { host: "smtp.example.test", port: 587 }, username: "u", password: "p", perMinute: 600, dailyLimit: 200 }, async () => null, yes);
  const flooded = await createMailingList(actor, made.id, "Lista", yes);
  if (!saved.ok || !flooded.ok) throw new Error("setup");
  await saveMailingList(flooded.id, { name: "Lista", formEnabled: true, formTitle: null, formText: null, consentText: "Tak" }, yes);
  const [{ id: senderId }] = await db.select({ id: brandSender.id }).from(brandSender).where(eq(brandSender.brandId, made.id));
  const receipts = Array.from({ length: 100 }, (_, i) => ({ id: randomUUID(), brandId: made.id, senderId, toEmail: `k${i}@${tag()}.example`, status: "sent" as const, attemptedAt: new Date(Date.now() - 1000 - i), createdAt: new Date(Date.now() - 3 * 86_400_000) }));
  await db.insert(outgoingMail).values(receipts);
  for (let i = 0; i < 25; i++) await ask(address("zmyslony"), flooded.id);
  await db.update(outgoingMail).set({ status: "failed", error: "address_refused", bounce: "hard", bouncedAt: new Date(), payload: null, attemptedAt: new Date() }).where(and(eq(outgoingMail.brandId, made.id), eq(outgoingMail.kind, "confirmation")));
  await guardSender(senderId);
  expect((await db.select().from(brandSender).where(eq(brandSender.id, senderId)))[0].autoPause).toBeNull();
  expect(await ask(address(), flooded.id)).toEqual({ ok: false, error: "sender_not_ready" });
  await db.update(outgoingMail).set({ status: "sent", error: null, bounce: null }).where(and(eq(outgoingMail.brandId, made.id), eq(outgoingMail.kind, "confirmation")));
  for (let i = 25; i < 40; i++) expect(await ask(address(), flooded.id)).toEqual({ ok: true });
  expect(await ask(address(), flooded.id)).toEqual({ ok: false, error: "daily_limit" });
  const receipt = { to: address(), name: "", subject: "s", html: "h", text: "t" };
  expect(await db.transaction((tx) => enqueue(tx, { kind: "transactional", brandId: made.id }, receipt))).toMatchObject({ ok: true });
});

it("only their own sign-up brings somebody back, for newsletters alone", async () => {
  const email = address();
  await signUp(email);
  await clickUnsubscribe(email);
  expect(await gets(email)).toBe(false);
  await signUp(email);
  expect(await gets(email)).toBe(true);
  // Cold mail stays stopped.
  expect(await db.$count(suppression, eq(suppression.value, email))).toBe(1);
  // And a second "no" counts like the first, although the block is an old one.
  await clickUnsubscribe(email);
  expect(await gets(email)).toBe(false);
  const other = address("blocked-later");
  await signUp(other);
  await addSuppressions(actor, [{ kind: "email", value: other }]);
  expect(await gets(other)).toBe(false);
  await signUp(address("other"));
  const domain = `${tag()}.example`;
  await signUp(`anna@${domain}`);
  await addSuppressions(actor, [{ kind: "domain", value: domain }]);
  expect(await gets(`anna@${domain}`)).toBe(false);
  // Nothing would reach them, so they are not even asked.
  expect(await ask(`ola@${domain}`)).toEqual({ ok: false, error: "address_refused" });
});

it("an erased person who signs up themselves is known again, but not to cold outreach", async () => {
  const email = address();
  await keepAway([{ hash: addressHash(email), unsubscribed: false }]);
  await signUp(email);
  expect(await gets(email)).toBe(true);
  expect(await db.$count(erasedAddress, eq(erasedAddress.hash, addressHash(email)))).toBe(0);
  expect(await db.$count(suppression, eq(suppression.value, email))).toBe(1);
});

it("a contact who gets another address has not agreed with it", async () => {
  const email = address();
  await add(email);
  const id = (await contactId(email)) as string;
  await updateContact(id, { email, firstName: "Ania", listIds: [] }, dns);
  expect(await gets(email)).toBe(true);
  const changed = address("changed");
  await updateContact(id, { email: changed, listIds: [] }, dns);
  expect(await gets(changed)).toBe(false);
});

it("a no outlives the contact, and people added by a member again", async () => {
  const email = address();
  await add(email);
  await clickUnsubscribe(email);
  await deleteContacts(actor, [(await contactId(email)) as string], false);
  await db.delete(suppression).where(eq(suppression.value, email));
  expect(await add(email)).toMatchObject({ added: 0, stopped: 1 });
  // A member who takes them back on purpose does so for their own reasons, not for newsletters.
  expect((await createContact(actor, { email }, dns, undefined, true)).ok).toBe(true);
  await db.delete(suppression).where(eq(suppression.value, email));
  expect(await add(email)).toMatchObject({ added: 0, stopped: 1 });
});

it("deleting a contact or a list takes the subscriptions and open sign-ups with it", async () => {
  const email = address();
  await add(email);
  await ask(email);
  await deleteContacts(actor, [(await contactId(email)) as string], false);
  expect((await subscribers(list, { q: email, page: 1 })).total).toBe(0);
  expect(await db.$count(signupRequest, eq(signupRequest.email, email))).toBe(0);
  const gone = await createMailingList(actor, brandId, `Krótka ${tag()}`, yes);
  if (!gone.ok) throw new Error(gone.error);
  const stays = address("stays");
  await add(stays, { listId: gone.id });
  expect(await deleteMailingList(actor, gone.id, yes)).toEqual({ ok: true });
  expect(await db.$count(mailingList, eq(mailingList.id, gone.id))).toBe(0);
  expect(await contactId(stays)).toBeDefined();
  expect(await db.$count(campaignContact, eq(campaignContact.contactId, (await contactId(stays)) as string))).toBe(0);
});

it("a site signs people up with its key: at once with their consent, by mail without it or after a no", async () => {
  const made = await createKey(actor, "", { name: `Site ${tag()}`, scopes: ["mail:send"], days: 90, brandId }, yes);
  if (!made.ok) throw new Error(made.error);
  const call = async (body: object, id: string = randomUUID()) => {
    const response = await subscriberApi.handle(new Request("http://localhost/api/v1/subscribers", { method: "POST", headers: { authorization: `Bearer ${made.key}`, "idempotency-key": id }, body: JSON.stringify(body) }));
    return { status: response.status, body: await response.json() };
  };
  const agreed = { at: "2026-12-20T10:00:00.000Z", text: "Chcę newsletter", source: "checkout" };
  const email = address();
  const id = randomUUID();
  expect(await call({ list, email, firstName: "Ola", consent: agreed }, id)).toEqual({ status: 201, body: { status: "active" } });
  expect(await call({ list, email, firstName: "Ola", consent: agreed }, id)).toEqual({ status: 201, body: { status: "active" } });
  expect((await subscribers(list, { q: email, page: 1 })).rows).toEqual([expect.objectContaining({ source: "api", consentAt: new Date(agreed.at), consentText: "Chcę newsletter (checkout)" })]);
  // An old link left only a hash that says "no": they are asked again.
  await keepAway([{ hash: addressHash(email), unsubscribed: true }]);
  expect(await call({ list, email, consent: agreed })).toEqual({ status: 201, body: { status: "pending" } });
  const asked = address("asked");
  expect(await call({ list, email: asked })).toEqual({ status: 201, body: { status: "pending" } });
  expect(await contactId(asked)).toBeUndefined();
  const no = address("no");
  await add(no);
  await clickUnsubscribe(no);
  expect(await call({ list, email: no, consent: agreed })).toEqual({ status: 201, body: { status: "pending" } });
  expect(await gets(no)).toBe(false);
  for (const [body, status] of [[{ list: randomUUID(), email: address() }, 404], [{ list, email: "nie" }, 400], [{ list, email: address(), consent: { ...agreed, at: "2030-01-01T00:00:00.000Z" } }, 400], [{ list, email: address(), consent: { ...agreed, text: "" } }, 400]] as const) expect((await call(body)).status).toBe(status);
  expect(await call({ list, email: `x@bad-${tag()}.example` })).toMatchObject({ status: 422, body: { error: { code: "address_refused" } } });
  // Another brand's list looks like one that never was.
  const stranger = await saveBrand(actor, null, { name: `Stranger ${tag()}`, website: null, logoId: null, look: DEFAULT_LOOK, locale: "pl", company: null, address: null, privacyUrl: null, linkDomains: [] });
  const foreign = stranger.ok && (await createMailingList(actor, stranger.id, "Obca", yes));
  expect((await call({ list: foreign && foreign.ok && foreign.id, email: address() })).status).toBe(404);
  await db.delete(brandSender).where(eq(brandSender.brandId, brandId));
  expect(await call({ list, email: address("late") })).toMatchObject({ status: 409, body: { error: { code: "sender_not_ready" } } });
  await db.delete(apiKey).where(eq(apiKey.brandId, brandId));
});

it("a leaked key takes those it signed up with it, but not who confirmed it themselves", async () => {
  const made = await createKey(actor, "", { name: `Leak ${tag()}`, scopes: ["mail:send"], days: 90, brandId }, yes);
  if (!made.ok) throw new Error(made.error);
  const [key] = await db.select().from(apiKey).where(and(eq(apiKey.brandId, brandId), eq(apiKey.last4, made.key.slice(-4))));
  const [word, confirmed, other] = [address("word"), address("confirmed"), address("other")];
  for (const email of [word, confirmed]) await db.transaction((tx) => subscribeFromSite(tx, key, brandId, list, { email, firstName: null }, { at: new Date(), text: "Tak" }));
  await add(other);
  await db.update(subscription).set({ confirmedAt: new Date() }).where(eq(subscription.contactId, (await contactId(confirmed)) as string));
  expect((await listKeys()).find((k) => k.id === key.id)?.signups).toBe(1);
  expect(await revokeKey(actor, key.id, true)).toEqual({ ok: true });
  expect([await gets(word), await gets(confirmed), await gets(other)]).toEqual([false, true, true]);
});
