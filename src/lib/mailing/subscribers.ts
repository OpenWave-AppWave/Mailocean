import { createHash, randomBytes } from "node:crypto";
import { and, asc, count, desc, eq, gt, ilike, inArray, sql } from "drizzle-orm";
import { accountEvent, brand, brandSender, contact, mailingList, series, signupRequest, subscription, suppression, user } from "@/db/schema";
import { isValidEmail, normaliseEmail, toStorable } from "@/lib/contact-import";
import { blockedAddresses } from "@/lib/contacts";
import { db, type Tx } from "@/lib/db";
import { checkDomains } from "@/lib/email-check";
import { addressHash, erasedAmong, readmit } from "@/lib/erased-address";
import { type Actor, memberOf, originOf } from "@/lib/origin";
import { allow } from "@/lib/rate-limit";
import { type Allowed, isUniqueViolation, type Result } from "@/lib/team";
import { confirmationMail } from "./confirmation";
import { enqueue, LINK_IN_TEXT, PER_KEY_DAY, type Refused } from "./queue";
import { startRuns } from "./series";
import { mayGetSql } from "./subscriptions";
import { renderBrand } from "./templates";

// Who gets the brands' newsletters. A subscriber is a contact with a consent for a list: when, to what, and how we know.
// Nobody gets here from cold outreach by themselves, and nobody who said "no" comes back unless they say so themselves.

const PAGE = 50;
export const MAX_ADD = 500;
const CONFIRM_MS = 48 * 3_600_000;
/** To one address, whoever asks and for whatever list. */
const CONFIRMATIONS_PER_HOUR = 3;
const CONFIRMATIONS_PER_DAY = 6;
const MAX_LISTS = 50;

// ---- Lists

const activeCount = sql<number>`(select count(*)::int from subscription s where s.list_id = "mailing_list"."id" and s.status = 'active')`;
export const mailingLists = () =>
  db
    .select({ id: mailingList.id, name: mailingList.name, brandId: mailingList.brandId, brand: brand.name, formEnabled: mailingList.formEnabled, active: activeCount })
    .from(mailingList)
    .innerJoin(brand, eq(brand.id, mailingList.brandId))
    .orderBy(asc(sql`lower(${brand.name})`), asc(sql`lower(${mailingList.name})`));

export async function getMailingList(id: string) {
  const [row] = await db.select({ list: mailingList, brand: { id: brand.id, name: brand.name, locale: brand.locale, privacyUrl: brand.privacyUrl }, active: activeCount }).from(mailingList).innerJoin(brand, eq(brand.id, mailingList.brandId)).where(eq(mailingList.id, id));
  return row ? { ...row.list, brand: row.brand, active: row.active } : null;
}

export async function createMailingList(memberId: string, brandId: string, name: string, allowed: Allowed): Promise<Result<{ id: string }>> {
  try {
    return await db.transaction(async (tx): Promise<Result<{ id: string }>> => {
      if (!(await allowed(tx))) return { ok: false, error: "unauthorized" };
      const [owner] = await tx.select({ id: brand.id }).from(brand).where(eq(brand.id, brandId)).for("update");
      if (!owner) return { ok: false, error: "not_found" };
      if ((await tx.$count(mailingList, eq(mailingList.brandId, brandId))) >= MAX_LISTS) return { ok: false, error: "too_many_lists" };
      const [row] = await tx.insert(mailingList).values({ brandId, name, createdById: memberId }).returning({ id: mailingList.id });
      return { ok: true, id: row.id };
    });
  } catch (error) {
    if (isUniqueViolation(error)) return { ok: false, error: "list_exists" };
    throw error;
  }
}

export type ListInput = { name: string; formEnabled: boolean; formTitle: string | null; formText: string | null; consentText: string | null };
/** A public form needs what the law and the reader need: the words of the consent, a privacy policy and a sender for the confirmation. */
export async function saveMailingList(id: string, input: ListInput, allowed: Allowed): Promise<Result> {
  try {
    return await db.transaction(async (tx): Promise<Result> => {
      if (!(await allowed(tx))) return { ok: false, error: "unauthorized" };
      const [current] = await tx
        .select({ privacyUrl: brand.privacyUrl, sender: brandSender.id })
        .from(mailingList)
        .innerJoin(brand, eq(brand.id, mailingList.brandId))
        .leftJoin(brandSender, and(eq(brandSender.brandId, brand.id), eq(brandSender.stream, "transactional")))
        .where(eq(mailingList.id, id));
      if (!current) return { ok: false, error: "not_found" };
      if (input.formEnabled) {
        if (!input.consentText) return { ok: false, error: "form_needs_consent" };
        if (!current.privacyUrl) return { ok: false, error: "form_needs_privacy" };
        if (!current.sender) return { ok: false, error: "form_needs_sender" };
      }
      await tx.update(mailingList).set(input).where(eq(mailingList.id, id));
      return { ok: true };
    });
  } catch (error) {
    if (isUniqueViolation(error)) return { ok: false, error: "list_exists" };
    throw error;
  }
}

/** With the consents of everyone on it; the people stay in Contacts. */
export const deleteMailingList = (memberId: string, id: string, allowed: Allowed) =>
  db.transaction(async (tx): Promise<Result> => {
    if (!(await allowed(tx))) return { ok: false, error: "unauthorized" };
    const [found] = await tx.select({ brandId: mailingList.brandId }).from(mailingList).where(eq(mailingList.id, id));
    if (found) await tx.select({ id: brand.id }).from(brand).where(eq(brand.id, found.brandId)).for("no key update");
    const people = await tx.$count(subscription, eq(subscription.listId, id));
    // People of a series would get no more of it, without a word.
    if (await tx.$count(series, eq(series.listId, id))) return { ok: false, error: "list_in_series" };
    const [row] = await tx.delete(mailingList).where(eq(mailingList.id, id)).returning({ name: mailingList.name });
    if (!row) return { ok: false, error: "not_found" };
    await tx.insert(accountEvent).values({ type: "mailing_list_removed", actorId: memberId, detail: `${row.name} (${people})` });
    return { ok: true };
  });

/** The list, held to the end of the transaction. The brand first: whatever deletes either takes them in this order. */
async function holdList(tx: Tx, id: string) {
  const [found] = await tx.select({ brandId: mailingList.brandId }).from(mailingList).where(eq(mailingList.id, id));
  if (!found) return null;
  await tx.select({ id: brand.id }).from(brand).where(eq(brand.id, found.brandId)).for("key share");
  const [list] = await tx.select().from(mailingList).where(eq(mailingList.id, id)).for("key share");
  return list ?? null;
}

// ---- People

export const SUBSCRIBER_FILTERS = ["active", "stopped", "unsubscribed"] as const;
export type SubscriberFilter = { q?: string; status?: (typeof SUBSCRIBER_FILTERS)[number]; page: number };
const person = {
  contactId: contact.id,
  email: contact.email,
  firstName: contact.firstName,
  lastName: contact.lastName,
  status: subscription.status,
  /** False for an active one whose address is blocked, does not exist, or who asked to be erased. */
  gets: mayGetSql,
  source: subscription.source,
  consentAt: subscription.consentAt,
  consentText: subscription.consentText,
  confirmedAt: subscription.confirmedAt,
  unsubscribedAt: subscription.unsubscribedAt,
  addedBy: user.name,
  originName: subscription.originName,
};
const people = () => db.select(person).from(subscription).innerJoin(contact, eq(contact.id, subscription.contactId)).leftJoin(user, eq(user.id, subscription.createdById)).$dynamic();

export async function subscribers(listId: string, { q, status, page }: SubscriberFilter) {
  const where = and(
    eq(subscription.listId, listId),
    q ? ilike(contact.email, `%${q.replace(/[\\%_]/g, "\\$&")}%`) : undefined,
    status === "unsubscribed" ? eq(subscription.status, "unsubscribed") : status ? and(eq(subscription.status, "active"), status === "active" ? mayGetSql : sql`not ${mayGetSql}`) : undefined,
  );
  const [[{ total }], rows] = await Promise.all([
    db.select({ total: count() }).from(subscription).innerJoin(contact, eq(contact.id, subscription.contactId)).where(where),
    people().where(where).orderBy(desc(subscription.createdAt), asc(contact.email)).limit(PAGE).offset((page - 1) * PAGE),
  ]);
  return { rows, total, pages: Math.max(1, Math.ceil(total / PAGE)) };
}
/** Everyone on the list with their consent, for a file. */
export const allSubscribers = (listId: string) => people().where(eq(subscription.listId, listId)).orderBy(asc(contact.email));

export type Consent = { at: Date; text: string };
export type NewSubscriber = { email: string; firstName: string | null; lastName: string | null };
export type Added = { added: number; already: number; stopped: number; invalid: number };

/**
 * Adds people who agreed somewhere else, with the member's or the site's word for it. Those who are blocked, erased or
 * unsubscribed are left out (`stopped`): only their own sign-up brings them back.
 */
export async function addSubscribers(actor: Actor, listId: string, source: "import" | "member" | "api", given: NewSubscriber[], consent: Consent, allowed: Allowed, check: typeof checkDomains = checkDomains): Promise<Result<Added>> {
  const rows = new Map(given.map((row) => [normaliseEmail(row.email), row] as const));
  const valid = [...rows.keys()].filter(isValidEmail).sort();
  const domainOf = (email: string) => email.slice(email.lastIndexOf("@") + 1);
  // Before the transaction: it must not wait for DNS.
  const mailable = await check(valid.map(domainOf));
  return db.transaction(async (tx): Promise<Result<Added>> => {
    if (!(await allowed(tx))) return { ok: false, error: "unauthorized" };
    if (!(await holdList(tx, listId))) return { ok: false, error: "not_found" };
    const barred = await blockedAddresses(valid, tx);
    const welcome = valid.filter((email) => !barred.has(email));
    const author = { createdById: memberOf(actor), ...originOf(actor) };
    if (welcome.length)
      await tx
        .insert(contact)
        .values(welcome.map((email) => ({ email, firstName: rows.get(email)?.firstName ?? null, lastName: rows.get(email)?.lastName ?? null, emailStatus: mailable.get(domainOf(email)) === false ? ("invalid" as const) : ("valid" as const), newsletterOnly: true, ...author })))
        .onConflictDoNothing();
    const known = welcome.length ? await tx.select({ id: contact.id, declinedAt: contact.declinedAt }).from(contact).where(inArray(contact.email, welcome)).orderBy(asc(contact.id)) : [];
    const found = known.filter((c) => !c.declinedAt);
    const added = found.length
      ? await tx
          .insert(subscription)
          .values(found.map(({ id }) => ({ listId, contactId: id, source, consentAt: consent.at, consentText: consent.text, ...author })))
          .onConflictDoNothing()
          .returning({ contactId: subscription.contactId })
      : [];
    const left = found.length ? await tx.$count(subscription, and(eq(subscription.listId, listId), inArray(subscription.contactId, found.map((c) => c.id)), eq(subscription.status, "unsubscribed"))) : 0;
    return { ok: true, added: added.length, already: found.length - added.length - left, stopped: valid.length - found.length + left, invalid: rows.size - valid.length };
  });
}

/** A member ends one subscription; the consent stays on record. */
export const removeSubscriber = (listId: string, contactId: string, allowed: Allowed) =>
  db.transaction(async (tx): Promise<Result> => {
    if (!(await allowed(tx))) return { ok: false, error: "unauthorized" };
    const [row] = await tx
      .update(subscription)
      .set({ status: "unsubscribed", unsubscribedAt: new Date() })
      .where(and(eq(subscription.listId, listId), eq(subscription.contactId, contactId), eq(subscription.status, "active")))
      .returning({ contactId: subscription.contactId });
    return row ? { ok: true } : { ok: false, error: "not_found" };
  });

/** A name somebody may have typed for somebody else, and it stands in mail later: no links, nothing a mail program makes one of. */
export function plainName(text: string): string | null {
  const name = toStorable(text).replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, " ").trim().slice(0, 100);
  return !name || LINK_IN_TEXT.test(name) || /@|[\p{L}\p{M}\p{N}-][.\u3002\uff0e\uff61]\p{L}{2}/u.test(name) ? null : name;
}

// ---- Their own sign-up: asked for in a form, true only once they say so from the mail

const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const TOKEN = /^[\w-]{43}$/;

/** The list behind a public form, with its brand's look; null when there is no such form. */
export async function publicList(id: string) {
  const [list] = await db.select().from(mailingList).where(and(eq(mailingList.id, id), eq(mailingList.formEnabled, true)));
  const look = list && (await renderBrand(list.brandId));
  if (!look) return null;
  const [owner] = await db.select({ privacyUrl: brand.privacyUrl }).from(brand).where(eq(brand.id, list.brandId));
  // Without a privacy policy there is no public form, also when it was removed later.
  return owner?.privacyUrl ? { ...list, look, privacyUrl: owner.privacyUrl } : null;
}

/** Sends a mail with a button; until it is pressed there is no contact and no subscription. `site`: the consent and key of a request through the API. */
export async function requestSignup(tx: Tx, listId: string, who: { email: string; firstName: string | null }, site?: { keyId: string; consentText?: string }): Promise<{ ok: true } | Refused | { ok: false; error: "list_not_found" }> {
  const list = await holdList(tx, listId);
  const look = list && (await renderBrand(list.brandId, tx));
  const words = site?.consentText ?? list?.consentText;
  if (!look || !words) return { ok: false, error: "list_not_found" };
  // Nothing would reach them, whatever they press.
  const domain = who.email.slice(who.email.lastIndexOf("@") + 1);
  if ((await tx.$count(suppression, and(eq(suppression.kind, "domain"), eq(suppression.value, domain)))) > 0) return { ok: false, error: "address_refused" };
  const person = addressHash(who.email);
  // The form's button pressed twice, also at the same moment: the mail is on its way.
  if (!site) await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`signup:${listId}:${person}`}))`);
  if (!site && (await tx.$count(signupRequest, and(eq(signupRequest.listId, listId), eq(signupRequest.email, who.email), gt(signupRequest.createdAt, sql`now() - interval '1 minute'`)))) > 0) return { ok: true };
  if (!allow(`signup-mail:${person}`, CONFIRMATIONS_PER_HOUR, 3_600_000) || !allow(`signup-mail:day:${person}`, CONFIRMATIONS_PER_DAY, 86_400_000)) return { ok: false, error: "too_many_for_recipient" };
  const token = randomBytes(32).toString("base64url");
  const queued = await enqueue(tx, { kind: "confirmation", brandId: list.brandId, keyId: site?.keyId }, { to: who.email, name: "", ...confirmationMail(look, list.name, new URL(`/s/confirm/${token}`, process.env.BETTER_AUTH_URL).href) });
  if (!queued.ok) return queued;
  // Beside an earlier one: a stranger who asks again must not make the link they have useless.
  await tx.insert(signupRequest).values({ listId, ...who, consentText: words, tokenHash: hash(token), expiresAt: new Date(Date.now() + CONFIRM_MS) });
  return { ok: true };
}

const waiting = (token: string) => and(eq(signupRequest.tokenHash, hash(token)), gt(signupRequest.expiresAt, new Date()));

/** What the page of the mailed link shows; null for a link that is wrong, used or old. Looking confirms nothing. */
export async function describeSignup(token: string) {
  if (!TOKEN.test(token)) return null;
  const [row] = await db.select({ list: mailingList.name, brandId: mailingList.brandId, consentText: signupRequest.consentText }).from(signupRequest).innerJoin(mailingList, eq(mailingList.id, signupRequest.listId)).where(waiting(token));
  const look = row && (await renderBrand(row.brandId));
  return look ? { list: row.list, consentText: row.consentText, look } : null;
}

/** The button of that page: from now on they get the list's newsletters, whatever stopped them before. Cold mail stays stopped. */
export function confirmSignup(token: string): Promise<{ ok: boolean }> {
  if (!TOKEN.test(token)) return Promise.resolve({ ok: false });
  return db.transaction(async (tx) => {
    const [asked] = await tx.select({ listId: signupRequest.listId, email: signupRequest.email }).from(signupRequest).where(waiting(token));
    // List, contact, request: a deletion of any of them takes them in this order.
    if (!asked || !(await holdList(tx, asked.listId))) return { ok: false };
    const { listId, email } = asked;
    await tx.select({ id: contact.id }).from(contact).where(eq(contact.email, email)).for("no key update");
    // All of this person's links together, in one order: two of them may be pressed at once.
    const open = await tx.select().from(signupRequest).where(and(eq(signupRequest.listId, listId), eq(signupRequest.email, email))).orderBy(asc(signupRequest.id)).for("update");
    const request = open.find((r) => r.tokenHash === hash(token));
    if (!request) return { ok: false };
    await tx.delete(signupRequest).where(and(eq(signupRequest.listId, listId), eq(signupRequest.email, email)));
    // An erased person is known again, by their own wish; cold outreach does not get them back with it.
    if ((await erasedAmong([email], tx)).size) {
      await readmit(email, tx);
      await tx.insert(suppression).values({ kind: "email", value: email, newsletter: true }).onConflictDoNothing();
    }
    // Of a contact we have, nothing changes that cold mail uses: neither the name nor whether the address works.
    const [who] = await tx.insert(contact).values({ email, firstName: request.firstName, newsletterOnly: true }).onConflictDoUpdate({ target: contact.email, set: { declinedAt: null } }).returning({ id: contact.id });
    const [before] = await tx.select({ status: subscription.status }).from(subscription).where(and(eq(subscription.listId, listId), eq(subscription.contactId, who.id)));
    const agreed = { status: "active" as const, source: "form" as const, consentAt: request.createdAt, consentText: request.consentText, confirmedAt: new Date(), unsubscribedAt: null, createdById: null, ...originOf(null) };
    await tx.insert(subscription).values({ listId, contactId: who.id, ...agreed }).onConflictDoUpdate({ target: [subscription.listId, subscription.contactId], set: agreed });
    // Not for somebody who was on the list all the time.
    if (before?.status !== "active") await startRuns(tx, who.id, { listId });
    return { ok: true };
  });
}

/** A site's sign-up through the API: at once with its word for the consent, else (also for somebody who once said no) after a mail. */
export async function subscribeFromSite(tx: Tx, key: { id: string; name: string }, brandId: string, listId: string, who: { email: string; firstName: string | null }, consent: Consent | null): Promise<{ ok: true; status: "active" | "pending" } | Refused | { ok: false; error: "list_not_found" }> {
  const list = await holdList(tx, listId);
  if (list?.brandId !== brandId || (!consent && !list.consentText)) return { ok: false, error: "list_not_found" };
  const [known] = await tx.select({ id: contact.id, declinedAt: contact.declinedAt, gets: sql<boolean | null>`case when ${subscription.listId} is not null then ${mayGetSql} end`, status: subscription.status }).from(contact).leftJoin(subscription, and(eq(subscription.contactId, contact.id), eq(subscription.listId, listId))).where(eq(contact.email, who.email));
  // Without a consent the answer is the same for everybody, so that a key does not show who is on the list.
  // After a click on a link from before an erasure only the hash of their address says "no".
  if (known?.gets && !(await erasedAmong([who.email], tx)).size) return { ok: true, status: consent ? "active" : "pending" };
  if (consent && !known?.status && !known?.declinedAt && !(await blockedAddresses([who.email], tx)).size) {
    const today = await tx.$count(subscription, and(eq(subscription.originId, key.id), gt(subscription.createdAt, new Date(Date.now() - 86_400_000))));
    if (today >= PER_KEY_DAY) return { ok: false, error: "daily_limit" };
    const author = originOf({ kind: "api_key", ...key });
    await tx.insert(contact).values({ ...who, newsletterOnly: true, ...author }).onConflictDoNothing();
    const [{ id }] = await tx.select({ id: contact.id }).from(contact).where(eq(contact.email, who.email));
    await tx.insert(subscription).values({ listId, contactId: id, source: "api", consentAt: consent.at, consentText: consent.text, ...author }).onConflictDoNothing();
    await startRuns(tx, id, { listId });
    return { ok: true, status: "active" };
  }
  const asked = await requestSignup(tx, listId, who, { keyId: key.id, consentText: consent?.text });
  return asked.ok || (!consent && asked.error === "too_many_for_recipient") ? { ok: true, status: "pending" } : asked;
}
