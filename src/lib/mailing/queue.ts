import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { and, count, desc, eq, gt, gte, inArray, isNotNull, isNull, lt, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import { apiKey, type BOUNCES, brand, brandSender, mailTemplate, OUTGOING_STATUSES, outgoingMail } from "@/db/schema";
import { db, type Executor, type Tx } from "@/lib/db";
import { addressHash, erasedAmong } from "@/lib/erased-address";
import { allow } from "@/lib/rate-limit";
import { derivedKeys, encryptSecret } from "@/lib/secrets";
import type { Allowed, Result } from "@/lib/team";
import { toSubjectLine } from "@/lib/template";
import { startOfDay } from "@/lib/time";
import { trimEnd } from "@/lib/trim-end";
import { fill } from "./render";

// Transactional mail from the request of a site to the queue, and what the team and the site may see of it later.
// A message is made whole when it is accepted, so a template changed afterwards does not change it.

export const PER_KEY_DAY = 5000;
export const PER_RECIPIENT_HOUR = 20;
/**
 * The codes that mean "there is no such address". A full or disabled mailbox, a rule, relaying or a server that is out of
 * order also refuse for good, but the next message may arrive.
 */
const DEAD_ADDRESS = /(?<![\d.])5\.1\.(?:1|2|3|6|10)(?![\d.]*\d)/;
/** What a server's words say about a message: its status or its whole answer. 5.7.x is a rule of the server, such as a spam filter. */
export const bounceKind = (words: string): (typeof BOUNCES)[number] =>
  DEAD_ADDRESS.test(words) ? "hard" : /(?<![\d.])5\.7\.\d/.test(words) ? "soft" : /(?<![\w.-])5(?:\.\d{1,3}\.\d|[0-5]\d(?![\w.]))/.test(words) ? "refused" : "soft";
/** It may be opened again, and a member can say so earlier. */
const REFUSED_DAYS = 30;
/** Whether a server already refused the address at least a day ago, in the time a refusal counts. */
export const refusedBefore = async (brandId: string, email: string) =>
  (await db.select({ id: outgoingMail.id }).from(outgoingMail).where(and(eq(outgoingMail.brandId, brandId), eq(outgoingMail.toEmail, email), eq(outgoingMail.error, "address_refused"), eq(outgoingMail.bounce, "refused"), gt(outgoingMail.bouncedAt, new Date(Date.now() - REFUSED_DAYS * 86_400_000)), lt(outgoingMail.bouncedAt, new Date(Date.now() - 86_400_000)))).limit(1)).length > 0;
/** Whether the address refused this brand's mail for good. */
export const refusedForGood = async (brandId: string, email: string, on: Executor = db) =>
  (await on.select({ id: outgoingMail.id }).from(outgoingMail).where(and(eq(outgoingMail.brandId, brandId), eq(outgoingMail.toEmail, email), eq(outgoingMail.bounce, "hard"), gt(outgoingMail.bouncedAt, new Date(Date.now() - REFUSED_DAYS * 86_400_000)))).limit(1)).length > 0;
/** Of the sender's day, for mails that ask whether a sign-up was theirs. */
const CONFIRMATION_SHARE = 0.2;
/** A mailbox's day, as in `sending.ts`. */
export const DAY_ZONE = "Europe/Warsaw";
const PAGE = 50;

export type Payload = { to: string; name: string; subject: string; html: string; text: string; headers?: Record<string, string> };
export const payloadAad = (id: string) => `outgoing_mail:${id}:payload`;
/** Our own mark in the headers: a returned message is known by it even when a service gave the mail another Message-ID. */
const signature = (id: string, key: Buffer) => createHmac("sha256", key).update(id).digest("base64url");
export const mailReference = (id: string) => `${id}.${signature(id, derivedKeys("mail-reference")[0])}`;
/** The newsletter message a link of it names, from an address bar. */
export const mailOf = (given: unknown) => z.uuid().safeParse(given).data ?? null;
/** The message a mark stands for; null for one somebody made up. */
export function referredMail(mark: string): string | null {
  const [, id, given] = /^([0-9a-f-]{36})\.([\w-]{43})$/.exec(mark) ?? [];
  if (!id || !z.uuid().safeParse(id).success) return null;
  return derivedKeys("mail-reference").some((key) => timingSafeEqual(Buffer.from(signature(id, key)), Buffer.from(given))) ? id : null;
}

/** The link as it will stand in the message, only to the brand's own sites: whoever fills in a value must not choose where its readers go. */
function brandLink(value: string, domains: string[]): string | null {
  // `URL` drops or changes these, so what it checks would not be what the reader gets.
  if (/[\s\p{Cc}\\]/u.test(value) || !URL.canParse(value)) return null;
  const url = new URL(value);
  return url.protocol === "https:" && !url.username && !url.password && !url.port && domains.includes(url.hostname) ? url.href : null;
}
/** Also without its "https:", which the value before it may end with. */
export const LINK_IN_TEXT = /\/\/|\bwww\./i;
/**
 * Mail programs also make a link of a bare "name.com", so its dots get a space after them. Refusing it would stop an order
 * to "ul.Długa". The recipient's own address, and the brand's domains and addresses at them, stay whole.
 */
const withoutBareDomains = (text: string, recipient: string, domains: string[]) =>
  text.replace(/\S+/g, (word) => {
    const name = trimEnd(word.toLowerCase(), ".,;:!?)");
    if (name === recipient || domains.includes(name.slice(name.lastIndexOf("@") + 1))) return word;
    return word.replace(/(?<=[\p{L}\p{M}\p{N}-])[.\u3002\uff0e\uff61](?=\p{L}{2})/gu, ". ");
  });

export type MailRequest = { template: string; to: { email: string; name: string }; values: ReadonlyMap<string, string> };
export type Refused = { ok: false; error: "template_not_found" | "unknown_value" | "missing_value" | "link_not_allowed" | "message_too_large" | "address_refused" | "sender_not_ready" | "daily_limit" | "too_many_for_recipient"; name?: string };

/** First in the transaction, before the key: deleting a brand takes them in the same order. */
export const holdBrandOf = (tx: Tx, keyId: string) => tx.select({ id: brand.id }).from(brand).where(eq(brand.id, sql`(select k.brand_id from ${apiKey} k where k.id = ${keyId})`)).for("key share");

/** Puts one message in the queue for the brand of this key. */
export async function acceptMail(tx: Tx, keyId: string, request: MailRequest): Promise<{ ok: true; id: string } | Refused> {
  const [found] = await tx
    .select({ template: mailTemplate, linkDomains: brand.linkDomains })
    .from(apiKey)
    .innerJoin(brand, eq(brand.id, apiKey.brandId))
    .innerJoin(mailTemplate, and(eq(mailTemplate.brandId, brand.id), eq(mailTemplate.kind, "transactional"), eq(mailTemplate.key, request.template)))
    .where(eq(apiKey.id, keyId));
  if (!found) return { ok: false, error: "template_not_found" };
  const { template, linkDomains } = found;

  const unknown = [...request.values.keys()].find((name) => !template.values.some((v) => v.name === name));
  if (unknown !== undefined) return { ok: false, error: "unknown_value", name: unknown };
  const values = new Map<string, string>();
  for (const { name, type, required } of template.values) {
    const given = request.values.get(name)?.trim();
    if (!given) {
      if (required) return { ok: false, error: "missing_value", name };
      continue;
    }
    const value = type === "link" ? brandLink(given, linkDomains) : LINK_IN_TEXT.test(given) ? null : withoutBareDomains(given, request.to.email, linkDomains);
    if (value === null) return { ok: false, error: "link_not_allowed", name };
    values.set(name, value);
  }
  const [subject, html, text] = [fill(template.subject, values, "text"), fill(template.html, values, "html"), fill(template.text, values, "text")];
  if (subject.tooLarge || html.tooLarge || text.tooLarge) return { ok: false, error: "message_too_large" };
  // An optional text may be empty; a button that leads nowhere may not.
  const dead = html.missing.find((name) => template.values.some((v) => v.name === name && v.type === "link"));
  if (dead) return { ok: false, error: "missing_value", name: dead };

  const payload: Payload = { to: request.to.email, name: request.to.name, subject: toSubjectLine(subject.out), html: html.out, text: text.out };
  return enqueue(tx, { kind: "transactional", brandId: template.brandId, templateId: template.id, keyId }, payload);
}

/** The one way into the queue: a sender that works, the limits, and no address that refused the brand's mail for good. */
export async function enqueue(tx: Tx, mail: { kind: "transactional" | "confirmation"; brandId: string; templateId?: string; keyId?: string }, payload: Payload): Promise<{ ok: true; id: string } | Refused> {
  if (await refusedForGood(mail.brandId, payload.to, tx)) return { ok: false, error: "address_refused" };
  // Held to the end, so that requests at the same moment count each other.
  const [sender] = await tx.select({ id: brandSender.id, status: brandSender.status, autoPause: brandSender.autoPause, dailyLimit: brandSender.dailyLimit }).from(brandSender).where(and(eq(brandSender.brandId, mail.brandId), eq(brandSender.stream, "transactional"))).for("update");
  if (!sender || sender.autoPause || sender.status === "auth_failed") return { ok: false, error: "sender_not_ready" };
  const now = new Date();
  const [today, dayAgo] = [startOfDay(DAY_ZONE, now), new Date(now.getTime() - 86_400_000)];
  // What takes a place in this sender's day: accepted or tried today, or still waiting since yesterday. Not what a revoked
  // key left untried.
  const ofBrand = await tx.$count(outgoingMail, and(eq(outgoingMail.senderId, sender.id), gt(outgoingMail.createdAt, dayAgo), or(gte(outgoingMail.createdAt, today), gte(outgoingMail.attemptedAt, today), eq(outgoingMail.status, "queued")), or(ne(outgoingMail.status, "failed"), isNotNull(outgoingMail.attemptedAt))));
  const ofKey = mail.keyId ? await tx.$count(outgoingMail, and(eq(outgoingMail.keyId, mail.keyId), gt(outgoingMail.createdAt, dayAgo))) : 0;
  if (ofBrand >= sender.dailyLimit || ofKey >= PER_KEY_DAY) return { ok: false, error: "daily_limit" };
  if (mail.kind === "confirmation") {
    // Strangers cause these, with any address they like: a small part of the day, and none for a while when many of the
    // addresses do not exist. Receipts and password resets go on, and so do sign-ups from the brand's own site.
    const [asked] = await tx
      .select({ total: count(), bounced: sql<number>`(count(*) filter (where ${outgoingMail.error} = 'address_refused' or ${outgoingMail.bounce} in ('hard', 'refused')))::int` })
      .from(outgoingMail)
      .where(and(eq(outgoingMail.brandId, mail.brandId), eq(outgoingMail.kind, "confirmation"), mail.keyId ? isNotNull(outgoingMail.keyId) : isNull(outgoingMail.keyId), gt(outgoingMail.createdAt, dayAgo)));
    if (asked.total >= Math.ceil(sender.dailyLimit * CONFIRMATION_SHARE)) return { ok: false, error: "daily_limit" };
    if (asked.total >= 20 && asked.bounced / asked.total > 0.3) return { ok: false, error: "sender_not_ready" };
  }
  // shortcut: in memory, so it starts again with the app; count rows by a hash of the address if that ever matters.
  if (!allow(`mail-to:${mail.brandId}:${addressHash(payload.to)}`, PER_RECIPIENT_HOUR, 3_600_000)) return { ok: false, error: "too_many_for_recipient" };

  const id = randomUUID();
  // Somebody who was erased still gets what they order, but nothing here remembers them.
  const erased = (await erasedAmong([payload.to], tx)).size > 0;
  await tx.insert(outgoingMail).values({ ...mail, id, senderId: sender.id, toEmail: erased ? null : payload.to, payload: encryptSecret(JSON.stringify(payload), payloadAad(id)) });
  return { ok: true, id };
}

/** For the key that sent it only; anything else is the same "not found". */
export async function mailStatus(keyId: string, id: string) {
  const [row] = await db.select({ id: outgoingMail.id, status: outgoingMail.status, error: outgoingMail.error, at: outgoingMail.attemptedAt, bounce: outgoingMail.bounce, complainedAt: outgoingMail.complainedAt }).from(outgoingMail).where(and(eq(outgoingMail.id, id), eq(outgoingMail.keyId, keyId)));
  return row ? { id: row.id, status: row.status, error: row.error, sentAt: row.status === "sent" ? row.at : null, bounce: row.bounce, complained: row.complainedAt !== null } : null;
}

/** A revoked key stops at once, with what it has put in the queue: it may have been revoked because somebody else had it. */
export async function dropQueued(tx: Tx, keyIds: string[]) {
  if (keyIds.length) await tx.update(outgoingMail).set({ status: "failed", error: "key_revoked", payload: null }).where(and(inArray(outgoingMail.keyId, keyIds), eq(outgoingMail.status, "queued")));
}

// ---- The log in the panel

export type LogFilter = { brandId?: string; status?: (typeof OUTGOING_STATUSES)[number]; page: number };
/** "a…@example.com": enough to recognise a message somebody asks about. */
const masked = sql<string | null>`regexp_replace(${outgoingMail.toEmail}, '^(.)[^@]*', '\\1…')`;

export async function mailLog({ brandId, status, page }: LogFilter) {
  // Newsletters have results of their own.
  const where = and(ne(outgoingMail.kind, "newsletter"), brandId ? eq(outgoingMail.brandId, brandId) : undefined, status && eq(outgoingMail.status, status));
  const [[{ total }], rows] = await Promise.all([
    db.select({ total: count() }).from(outgoingMail).where(where),
    db
      .select({ id: outgoingMail.id, brand: brand.name, kind: outgoingMail.kind, templateId: outgoingMail.templateId, template: mailTemplate.name, to: masked, status: outgoingMail.status, error: outgoingMail.error, bounce: outgoingMail.bounce, complainedAt: outgoingMail.complainedAt, createdAt: outgoingMail.createdAt })
      .from(outgoingMail)
      .innerJoin(brand, eq(brand.id, outgoingMail.brandId))
      .leftJoin(mailTemplate, eq(mailTemplate.id, outgoingMail.templateId))
      .where(where)
      .orderBy(desc(outgoingMail.createdAt), desc(outgoingMail.id))
      .limit(PAGE)
      .offset((page - 1) * PAGE),
  ]);
  return { rows, total, pages: Math.max(1, Math.ceil(total / PAGE)) };
}

/** The person says their address works again: mail goes to it as before. */
export const allowAgain = (id: string, allowed: Allowed) =>
  db.transaction(async (tx): Promise<Result> => {
    if (!(await allowed(tx))) return { ok: false, error: "unauthorized" };
    const { rowCount } = await tx.update(outgoingMail).set({ bounce: "soft", bouncedAt: new Date() }).where(and(eq(outgoingMail.bounce, "hard"), sql`(${outgoingMail.brandId}, ${outgoingMail.toEmail}) = (select m.brand_id, m.to_email from ${outgoingMail} m where m.id = ${id})`));
    return rowCount ? { ok: true } : { ok: false, error: "not_found" };
  });

/** Takes an address out of the log; `on` is the transaction that erases a contact. What still waits goes out all the same. */
export async function forgetRecipients(emails: string[], on: Tx) {
  if (!emails.length) return 0;
  const { rowCount } = await on.update(outgoingMail).set({ toEmail: null }).where(sql`${outgoingMail.toEmail} = any(${sql.param(emails)})`);
  return rowCount ?? 0;
}
export const eraseFromLog = (email: string, allowed: Allowed) =>
  db.transaction(async (tx): Promise<{ ok: true; count: number } | { ok: false; error: string }> => ((await allowed(tx)) ? { ok: true, count: await forgetRecipients([email], tx) } : { ok: false, error: "unauthorized" }));
