import { randomUUID } from "node:crypto";
import { and, asc, eq, sql } from "drizzle-orm";
import { accountEvent, type AccountEventType, brand, type BrandLook, brandSender, type MailStream, mailbox, mediaAsset, sendingDomain, user } from "@/db/schema";
import { db, type Tx } from "@/lib/db";
import { testImap, testSmtp } from "@/lib/mail-connection";
import type { MailServer } from "@/lib/mail-discovery";
import { onItsWay } from "./newsletters";
import { checkDomainSoon, domainFor } from "@/lib/mailboxes";
import { isFreeMailDomain } from "@/lib/reply-parse";
import { decryptSecret, encryptSecret } from "@/lib/secrets";
import { actorIsActive, type Allowed, isUniqueViolation, normalizeEmail, type Result, type SignedIn, stillSignedIn } from "@/lib/team";
import { remakeTemplates } from "./templates";

// Brands of our own and the servers their newsletters and transactional mail go through. Cold mail never uses these
// senders and brand mail never uses a cold mailbox: complaints about one would lower the delivery of the other.

export type BrandInput = {
  name: string;
  website: string | null;
  logoId: string | null;
  look: BrandLook;
  locale: "pl" | "en";
  company: string | null;
  address: string | null;
  privacyUrl: string | null;
  linkDomains: string[];
};
export type SenderInput = { fromName: string; fromEmail: string; replyTo: string | null; smtp: MailServer; username: string; password: string | null; perMinute: number; dailyLimit: number };

export const senderPasswordAad = (id: string) => `brand_sender:${id}:password`;
export const returnsPasswordAad = (id: string) => `brand_sender:${id}:imap_password`;
const audit = (tx: Tx, type: AccountEventType, actorId: string, detail: string) => tx.insert(accountEvent).values({ type, actorId, detail });

export const brandNames = () => db.select({ id: brand.id, name: brand.name }).from(brand).orderBy(asc(sql`lower(${brand.name})`));

export function listBrands() {
  return db
    .select({
      id: brand.id,
      name: brand.name,
      website: brand.website,
      logoId: brand.logoId,
      senders: sql<{ stream: MailStream; fromEmail: string; status: string }[]>`coalesce((select json_agg(json_build_object('stream', s.stream, 'fromEmail', s.from_email, 'status', s.status) order by s.stream) from brand_sender s where s.brand_id = "brand"."id"), '[]'::json)`,
    })
    .from(brand)
    .orderBy(asc(sql`lower(${brand.name})`));
}

/** A brand with its senders, without their passwords. */
export async function getBrand(id: string) {
  const [[row], senders] = await Promise.all([
    db.select().from(brand).where(eq(brand.id, id)),
    db
      .select({
        id: brandSender.id,
        stream: brandSender.stream,
        fromName: brandSender.fromName,
        fromEmail: brandSender.fromEmail,
        replyTo: brandSender.replyTo,
        host: brandSender.host,
        port: brandSender.port,
        username: brandSender.username,
        perMinute: brandSender.perMinute,
        dailyLimit: brandSender.dailyLimit,
        returnEmail: brandSender.returnEmail,
        imapHost: brandSender.imapHost,
        imapPort: brandSender.imapPort,
        imapUsername: brandSender.imapUsername,
        returnsReadAt: brandSender.returnsReadAt,
        returnsError: brandSender.returnsError,
        autoPause: brandSender.autoPause,
        status: brandSender.status,
        statusDetail: brandSender.statusDetail,
        checkedAt: brandSender.checkedAt,
        chosenBy: user.name,
        domainId: brandSender.domainId,
        domain: sendingDomain.name,
        dnsCheck: sendingDomain.dnsCheck,
      })
      .from(brandSender)
      .innerJoin(sendingDomain, eq(sendingDomain.id, brandSender.domainId))
      .leftJoin(user, eq(user.id, brandSender.chosenById))
      .where(eq(brandSender.brandId, id)),
  ]);
  return row ? { ...row, senders } : null;
}

/** Adds a brand (`id` null) or changes one. Another domain for its links, or another site behind its logo, needs `proven`: a member who gave their own password. */
export async function saveBrand(memberId: string, id: string | null, input: BrandInput, allowed: Allowed = (tx) => actorIsActive(tx, memberId), proven = false): Promise<Result<{ id: string }>> {
  if (input.logoId) {
    const [logo] = await db.select({ kind: mediaAsset.kind }).from(mediaAsset).where(eq(mediaAsset.id, input.logoId));
    if (logo?.kind !== "image") return { ok: false, error: "logo_not_found" };
  }
  try {
    return await db.transaction(async (tx): Promise<Result<{ id: string }>> => {
      if (!(await allowed(tx))) return { ok: false, error: "unauthorized" };
      const [current] = id ? await tx.select({ linkDomains: brand.linkDomains, website: brand.website }).from(brand).where(eq(brand.id, id)).for("update") : [];
      const added = current ? input.linkDomains.filter((domain) => !current.linkDomains.includes(domain)) : [];
      const site = input.website && new URL(input.website).hostname;
      const moved = Boolean(current && site && site !== (current.website && new URL(current.website).hostname) && !current.linkDomains.includes(site));
      // Whoever holds a key of this brand can send people to its domains; the logo of all its mail leads to its site.
      if ((added.length || moved) && !proven) return { ok: false, error: "own_password_required" };
      const [row] = id
        ? await tx.update(brand).set({ ...input, updatedAt: new Date() }).where(eq(brand.id, id)).returning({ id: brand.id })
        : await tx.insert(brand).values({ ...input, createdById: memberId }).returning({ id: brand.id });
      if (!row) return { ok: false, error: "not_found" };
      if (added.length || moved) await audit(tx, "brand_domains_changed", memberId, `${input.name}: ${[...new Set([...added, ...(moved ? [site as string] : [])])].join(", ")}`);
      await remakeTemplates(tx, row.id);
      return { ok: true, id: row.id };
    });
  } catch (error) {
    if (isUniqueViolation(error)) return { ok: false, error: "brand_exists" };
    throw error;
  }
}

/** A newsletter that starts at this moment holds it as well, so one of the two sees the other. */
const holdBrand = (tx: Tx, id: string) => tx.select({ id: brand.id }).from(brand).where(eq(brand.id, id)).for("no key update");

/** Deletes a brand with its senders; the servers' passwords go with them. */
export async function deleteBrand(memberId: string, id: string, allowed: Allowed = (tx) => actorIsActive(tx, memberId)): Promise<Result> {
  return db.transaction(async (tx): Promise<Result> => {
    if (!(await allowed(tx))) return { ok: false, error: "unauthorized" };
    await holdBrand(tx, id);
    if (await onItsWay(tx, id)) return { ok: false, error: "newsletter_on_its_way" };
    const [row] = await tx.delete(brand).where(eq(brand.id, id)).returning({ name: brand.name });
    if (!row) return { ok: false, error: "not_found" };
    await audit(tx, "brand_removed", memberId, row.name);
    return { ok: true };
  });
}

const domainUsedByMailbox = async (domain: string, on: Tx | typeof db = db) =>
  (await on.select({ id: mailbox.id }).from(mailbox).innerJoin(sendingDomain, eq(sendingDomain.id, mailbox.domainId)).where(eq(sendingDomain.name, domain)).limit(1)).length > 0;

/**
 * Logs in to the server, then saves the sender. A first server, another one, another login or address needs `allowed`,
 * the member's own password: what the brand sends, or the answers to it, go there from then on. The stored password is
 * only ever sent to the server and login it was saved for.
 */
export async function saveSender(by: SignedIn, brandId: string, stream: MailStream, input: SenderInput, tester: typeof testSmtp = testSmtp, allowed?: Allowed): Promise<Result> {
  const fromEmail = normalizeEmail(input.fromEmail);
  const domain = fromEmail.split("@")[1];
  if (isFreeMailDomain(domain)) return { ok: false, error: "sender_free_mail" };
  if (await domainUsedByMailbox(domain)) return { ok: false, error: "sender_cold_domain" };
  const [[owner], [current]] = await Promise.all([
    db.select({ name: brand.name }).from(brand).where(eq(brand.id, brandId)),
    db.select().from(brandSender).where(and(eq(brandSender.brandId, brandId), eq(brandSender.stream, stream))),
  ]);
  if (!owner) return { ok: false, error: "not_found" };

  const replyTo = input.replyTo && normalizeEmail(input.replyTo);
  const moved = !current || current.host !== input.smtp.host || current.port !== input.smtp.port || current.username !== input.username;
  if (moved && !input.password) return { ok: false, error: "smtp_password_required" };
  // Where the mail and the answers to it go: asked for, and written down with who chose it.
  const redirected = moved || current.fromEmail !== fromEmail || current.replyTo !== replyTo;
  // More mail than now is asked for as well.
  const raised = Boolean(current && (input.perMinute > current.perMinute || input.dailyLimit > current.dailyLimit));
  if ((redirected || raised) && !allowed) return { ok: false, error: "own_password_required" };
  const password = input.password ?? decryptSecret(current.password, senderPasswordAad(current.id));
  if (moved || input.password) {
    const failure = await tester(input.smtp, { username: input.username, password });
    if (failure) return { ok: false, error: `smtp_${failure}` };
  }

  const domainId = await domainFor(by.id, fromEmail);
  const id = current?.id ?? randomUUID();
  const saved = await db.transaction(async (tx) => {
    if (!(await (allowed?.(tx) ?? stillSignedIn(tx, by.id, by.sessionId)))) return "unauthorized";
    // Taken by both sides: a cold mailbox added at this moment waits here, or is seen below.
    await tx.select({ id: sendingDomain.id }).from(sendingDomain).where(eq(sendingDomain.id, domainId)).for("update");
    if (await domainUsedByMailbox(domain, tx)) return "sender_cold_domain";
    const now = new Date();
    const values = {
      fromName: input.fromName,
      fromEmail,
      replyTo,
      domainId,
      host: input.smtp.host,
      port: input.smtp.port,
      username: input.username,
      perMinute: input.perMinute,
      dailyLimit: input.dailyLimit,
      updatedAt: now,
      ...((moved || input.password) && { password: encryptSecret(password, senderPasswordAad(id)), status: "ok" as const, statusDetail: null, checkedAt: now }),
      ...(redirected && { chosenById: by.id }),
    };
    if (current) {
      // Changed by somebody else while the server answered: what was checked is not what would be saved.
      const [row] = await tx.update(brandSender).set(values).where(and(eq(brandSender.id, id), eq(brandSender.updatedAt, current.updatedAt))).returning({ id: brandSender.id });
      if (!row) return "sender_changed";
    } else {
      const [row] = await tx
        .insert(brandSender)
        .values({ ...values, id, brandId, stream, password: encryptSecret(password, senderPasswordAad(id)) })
        .onConflictDoNothing()
        .returning({ id: brandSender.id });
      if (!row) return "sender_changed";
    }
    if (redirected || raised || input.password) await audit(tx, "brand_sender_saved", by.id, `${owner.name}: ${fromEmail}${replyTo ? ` (${replyTo})` : ""}, ${input.smtp.host}:${input.smtp.port}`);
    return null;
  });
  if (saved) return { ok: false, error: saved };
  await checkDomainSoon(domainId);
  return { ok: true };
}

export async function deleteSender(memberId: string, brandId: string, stream: MailStream, allowed: Allowed = (tx) => actorIsActive(tx, memberId)): Promise<Result> {
  return db.transaction(async (tx): Promise<Result> => {
    if (!(await allowed(tx))) return { ok: false, error: "unauthorized" };
    await holdBrand(tx, brandId);
    if (stream === "marketing" && (await onItsWay(tx, brandId))) return { ok: false, error: "newsletter_on_its_way" };
    const [row] = await tx
      .delete(brandSender)
      .where(and(eq(brandSender.brandId, brandId), eq(brandSender.stream, stream)))
      .returning({ fromEmail: brandSender.fromEmail, name: sql<string>`(select b.name from brand b where b.id = "brand_sender"."brand_id")` });
    if (!row) return { ok: false, error: "not_found" };
    await audit(tx, "brand_sender_removed", memberId, `${row.name}: ${row.fromEmail}`);
    return { ok: true };
  });
}

export type ReturnsInput = { returnEmail: string | null; imap: MailServer; username: string; password: string | null };

/**
 * Logs in to the mailbox bounces and complaints are read from, then saves it. They quote whole messages, so where they go
 * always takes `allowed`, the member's own password.
 */
export async function saveReturns(memberId: string, brandId: string, stream: MailStream, input: ReturnsInput, allowed: Allowed, tester: typeof testImap = testImap): Promise<Result> {
  const [current] = await db.select().from(brandSender).where(and(eq(brandSender.brandId, brandId), eq(brandSender.stream, stream)));
  if (!current) return { ok: false, error: "not_found" };
  const moved = current.imapHost !== input.imap.host || current.imapPort !== input.imap.port || current.imapUsername !== input.username;
  if (moved && !input.password) return { ok: false, error: "smtp_password_required" };
  const password = input.password ?? decryptSecret(current.imapPassword as string, returnsPasswordAad(current.id));
  const failure = await tester(input.imap, { username: input.username, password });
  if (failure) return { ok: false, error: `smtp_${failure}` };
  const now = new Date();
  const returnEmail = input.returnEmail && normalizeEmail(input.returnEmail);
  return changeReturns(memberId, current, allowed, `${returnEmail ?? current.fromEmail}, ${input.imap.host}:${input.imap.port}`, {
    returnEmail,
    imapHost: input.imap.host,
    imapPort: input.imap.port,
    imapUsername: input.username,
    imapPassword: encryptSecret(password, returnsPasswordAad(current.id)),
    returnsError: null,
    returnsChosenById: memberId,
    ...(moved && { imapUidValidity: null, imapLastUid: null, returnsSince: now, returnsCheckedAt: null, returnsReadAt: null }),
  });
}

/** Bounces go back to the sender's own address and are not read any more. */
export async function deleteReturns(memberId: string, brandId: string, stream: MailStream, allowed: Allowed = (tx) => actorIsActive(tx, memberId)): Promise<Result> {
  const [current] = await db.select().from(brandSender).where(and(eq(brandSender.brandId, brandId), eq(brandSender.stream, stream)));
  if (!current?.imapHost) return { ok: false, error: "not_found" };
  return changeReturns(memberId, current, allowed, "—", { returnEmail: null, imapHost: null, imapPort: null, imapUsername: null, imapPassword: null, imapUidValidity: null, imapLastUid: null, returnsSince: null, returnsCheckedAt: null, returnsReadAt: null, returnsError: null, returnsChosenById: null });
}

const changeReturns = (memberId: string, current: typeof brandSender.$inferSelect, allowed: Allowed, detail: string, values: Partial<typeof brandSender.$inferInsert>) =>
  db.transaction(async (tx): Promise<Result> => {
    if (!(await allowed(tx))) return { ok: false, error: "unauthorized" };
    const [row] = await tx
      .update(brandSender)
      .set({ ...values, updatedAt: new Date() })
      .where(and(eq(brandSender.id, current.id), eq(brandSender.updatedAt, current.updatedAt)))
      .returning({ id: brandSender.id });
    if (!row) return { ok: false, error: "sender_changed" };
    await audit(tx, "brand_returns_changed", memberId, `${current.fromEmail}: ${detail}`);
    return { ok: true };
  });

/** Logs in with the stored password and records how it went. */
export async function checkSender(brandId: string, stream: MailStream, tester: typeof testSmtp = testSmtp): Promise<Result> {
  const [row] = await db.select().from(brandSender).where(and(eq(brandSender.brandId, brandId), eq(brandSender.stream, stream)));
  if (!row) return { ok: false, error: "not_found" };
  const failure = await tester({ host: row.host, port: row.port }, { username: row.username, password: decryptSecret(row.password, senderPasswordAad(row.id)) });
  const status = !failure ? "ok" : failure === "wrong_password" ? "auth_failed" : "connection_failed";
  // Only if it is still the server that was asked.
  await db.update(brandSender).set({ status, statusDetail: failure, checkedAt: new Date() }).where(and(eq(brandSender.id, row.id), eq(brandSender.updatedAt, row.updatedAt)));
  return failure ? { ok: false, error: `smtp_${failure}` } : { ok: true };
}
