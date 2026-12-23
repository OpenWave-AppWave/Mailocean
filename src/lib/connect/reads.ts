import { and, asc, desc, eq, gte, inArray, isNotNull, sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { campaign, CAMPAIGN_STATUSES, campaignMailbox, campaignStep, contact, contactList, contactListMember, LEAD_STATUSES, product, REPLY_CATEGORIES, reply, user } from "@/db/schema";
import { blockedSql } from "@/lib/contacts";
import { normaliseEmail } from "@/lib/contact-import";
import { db } from "@/lib/db";
import { normalized } from "@/lib/ocean/normalized";
import { verifyUnsubscribeToken } from "@/lib/unsubscribe-token";

// Lists for `/api/v1`, newest first, one page after a position. Positions keep the database's microseconds: with a
// JavaScript date two rows of the same millisecond would be skipped or repeated.

export type Position = { at: string; id: string };
const positionOf = (column: PgColumn) => sql<string>`to_char(${column}, 'YYYY-MM-DD"T"HH24:MI:SS.US')`;
// The first condition repeats part of the second, because only it can use an index on the time alone.
const after = (column: PgColumn, id: PgColumn, position: Position | null) =>
  position ? sql`${column} <= ${position.at}::timestamp and (${column}, ${id}) < (${position.at}::timestamp, ${position.id}::uuid)` : undefined;

const personColumns = {
  id: contact.id,
  createdAt: contact.createdAt,
  updatedAt: contact.updatedAt,
  email: contact.email,
  firstName: contact.firstName,
  lastName: contact.lastName,
  company: contact.company,
  title: contact.title,
  website: contact.website,
  phone: contact.phone,
  customFields: contact.customFields,
  emailStatus: contact.emailStatus,
  verification: contact.verification,
  blocked: blockedSql,
  stage: contact.leadStatus,
  leadAt: contact.leadAt,
  value: contact.leadValue,
  ownerId: contact.leadOwnerId,
  ownerName: user.name,
};
const people = () => db.select({ ...personColumns, position: positionOf(contact.createdAt) }).from(contact).leftJoin(user, eq(user.id, contact.leadOwnerId)).$dynamic();
export type PersonRow = Awaited<ReturnType<typeof contactsAfter>>[number];

export type Find = { name?: string; email?: string; phone?: string };
/** The digits of a phone without the Polish country code, however it is written. */
const phoneDigits = (value: string) => value.replace(/\D/g, "").replace(/^(?:00)?48(?=\d{9}$)/, "");
/** Whole values only: with parts of them an assistant could spell out what its tokens hide (contract K7). */
function findsPerson({ name, email, phone }: Find) {
  return and(
    email === undefined ? undefined : eq(contact.email, normaliseEmail(email)),
    phone === undefined ? undefined : phoneDigits(phone).length < 6 ? sql`false` : sql`regexp_replace(regexp_replace(${contact.phone}, '\\D', '', 'g'), '^(00)?48([0-9]{9})$', '\\2') = ${phoneDigits(phone)}`,
    name === undefined ? undefined : sql`lower(regexp_replace(trim(concat_ws(' ', ${contact.firstName}, ${contact.lastName})), '\\s+', ' ', 'g')) = lower(${normalized(name).trim().replace(/\s+/g, " ")}) and ${name.trim()} <> ''`,
  );
}

/** Contacts by when they were added; with `leads` only those in the pipeline. */
export function contactsAfter(filter: { find?: Find; leads?: boolean; stage?: (typeof LEAD_STATUSES)[number]; ownerId?: string; updatedSince?: Date }, position: Position | null, limit: number) {
  return people()
    .where(
      and(
        filter.find && findsPerson(filter.find),
        filter.leads ? isNotNull(contact.leadStatus) : undefined,
        filter.stage && eq(contact.leadStatus, filter.stage),
        filter.ownerId ? eq(contact.leadOwnerId, filter.ownerId) : undefined,
        filter.updatedSince && gte(contact.updatedAt, filter.updatedSince),
        after(contact.createdAt, contact.id, position),
      ),
    )
    // "nulls last" as in contact_added_idx, although the column is never null: otherwise every page sorts the whole table.
    .orderBy(sql`${contact.createdAt} desc nulls last`, desc(contact.id))
    .limit(limit);
}

/** The contacts behind a page of replies. */
export async function peopleByIds(ids: string[]) {
  return new Map((ids.length ? await people().where(inArray(contact.id, ids)) : []).map((p) => [p.id, p]));
}

export async function personById(id: string) {
  const [row] = await people().where(eq(contact.id, id));
  return row ?? null;
}

export function listsOf(contactId: string) {
  return db
    .select({ id: contactList.id, name: contactList.name })
    .from(contactListMember)
    .innerJoin(contactList, eq(contactList.id, contactListMember.listId))
    .where(eq(contactListMember.contactId, contactId))
    .orderBy(asc(contactList.name));
}

/** Without audience and readiness, which the panel's list works out from every contact. */
export function campaignsAfter(filter: { status?: (typeof CAMPAIGN_STATUSES)[number] }, position: Position | null, limit: number) {
  return db
    .select({
      id: campaign.id,
      name: campaign.name,
      status: campaign.status,
      product: product.name,
      steps: sql<number>`(select count(*)::int from ${campaignStep} cs where cs.campaign_id = "campaign"."id")`,
      mailboxes: sql<number>`(select count(*)::int from ${campaignMailbox} cm where cm.campaign_id = "campaign"."id")`,
      createdAt: campaign.createdAt,
      updatedAt: campaign.updatedAt,
      position: positionOf(campaign.createdAt),
    })
    .from(campaign)
    .leftJoin(product, eq(product.id, campaign.productId))
    .where(and(filter.status && eq(campaign.status, filter.status), after(campaign.createdAt, campaign.id, position)))
    .orderBy(desc(campaign.createdAt), desc(campaign.id))
    .limit(limit);
}

export async function campaignExists(id: string) {
  const [row] = await db.select({ id: campaign.id }).from(campaign).where(eq(campaign.id, id));
  return Boolean(row);
}

const replyColumns = {
  id: reply.id,
  contactId: reply.contactId,
  campaignId: reply.campaignId,
  campaignName: campaign.name,
  category: reply.category,
  categorySetBy: reply.categorySetBy,
  handled: reply.handled,
  verified: reply.verified,
  receivedAt: reply.receivedAt,
  fromEmail: reply.fromEmail,
  fromName: reply.fromName,
  subject: reply.subject,
  summary: reply.summary,
};

/** What people wrote back, without automatic answers and bounces. */
export function repliesAfter(filter: { category?: (typeof REPLY_CATEGORIES)[number]; campaignId?: string; contactId?: string; handled?: boolean }, position: Position | null, limit: number) {
  return db
    .select({ ...replyColumns, position: positionOf(reply.receivedAt) })
    .from(reply)
    .leftJoin(campaign, eq(campaign.id, reply.campaignId))
    .where(
      and(
        eq(reply.kind, "reply"),
        filter.category && eq(reply.category, filter.category),
        filter.campaignId ? eq(reply.campaignId, filter.campaignId) : undefined,
        filter.contactId ? eq(reply.contactId, filter.contactId) : undefined,
        filter.handled === undefined ? undefined : eq(reply.handled, filter.handled),
        after(reply.receivedAt, reply.id, position),
      ),
    )
    .orderBy(desc(reply.receivedAt), desc(reply.id))
    .limit(limit);
}

/**
 * What may be the token of an unsubscribe link, each half 22 characters long. It starts at a word's start or after an
 * encoded slash: tried from every character instead, a long word of a stranger would hold the process for seconds.
 */
const LINK_TOKEN = /(?:(%(?:25)*2F)|(?<![\w-]))([\w-]{16,32}\.[\w-]{16,32})/gi;

export async function replyById(id: string) {
  const [row] = await db
    .select({ ...replyColumns, body: reply.body })
    .from(reply)
    .leftJoin(campaign, eq(campaign.id, reply.campaignId))
    .where(and(eq(reply.id, id), eq(reply.kind, "reply")));
  // The quoted footer holds a link that blocks the person: reading must not be enough for that. Known by its signature, since
  // mail systems rewrite links (Safe Links: `%2Fu%2F<token>`).
  return row ? { ...row, body: row.body.replace(LINK_TOKEN, (all, slash: string | undefined, token: string) => (verifyUnsubscribeToken(token) ? `${slash ?? ""}[…]` : all)) } : null;
}
