import { and, asc, eq, sql, type SQL } from "drizzle-orm";
import { brand, contact, mailClick, mailingList, newsletter, segment, type SegmentRule, subscription } from "@/db/schema";
import { db, errorCode } from "@/lib/db";
import { type Allowed, isForeignKeyViolation, isUniqueViolation, type Result } from "@/lib/team";
import { atLocal } from "@/lib/time";
import { personClicks } from "./clicks";
import { DAY_ZONE } from "./queue";
import { mayGetSql } from "./subscriptions";

// Saved conditions on the subscribers of one brand. They become SQL here and nowhere else; a value never is part of it.

export const MAX_RULES = 10;
const MAX_SEGMENTS = 100;
const FIELDS = { firstName: contact.firstName, lastName: contact.lastName, company: contact.company, title: contact.title } as const;
export const SEGMENT_FIELDS = Object.keys(FIELDS);

function condition(brandId: string, rule: SegmentRule): SQL {
  switch (rule.kind) {
    case "list":
      return sql`exists (select 1 from ${subscription} s where s.contact_id = "contact"."id" and s.list_id = ${rule.listId}::uuid and s.status = 'active')`;
    case "joined": {
      const day = sql.param(atLocal(DAY_ZONE, `${rule.day}T00:00`), subscription.createdAt);
      // Somebody who came back joined then.
      const joined = sql`greatest("subscription"."created_at", "subscription"."confirmed_at")`;
      return rule.when === "after" ? sql`${joined} >= ${day}` : sql`${joined} < ${day}`;
    }
    case "clicked": {
      const since = sql`now() - make_interval(days => ${rule.days}::int)`;
      const who = sql`(select contact_id from ${personClicks(sql`m.brand_id = ${brandId}::uuid and m.contact_id is not null and k.mail_id in (select r.mail_id from ${mailClick} r where r.last_at > ${since})`)} where last_at > ${since})`;
      return rule.did ? sql`"contact"."id" in ${who}` : sql`"contact"."id" not in ${who}`;
    }
    case "field": {
      const value = Object.hasOwn(FIELDS, rule.name) ? sql`${FIELDS[rule.name as keyof typeof FIELDS]}` : sql`${contact.customFields} ->> ${rule.name}`;
      return sql`lower(trim(coalesce(${value}, ''))) = lower(${rule.value})`;
    }
  }
}
/** Whether a subscription (with its contact) meets every condition. */
export const inSegment = (brandId: string, rules: SegmentRule[]) => and(...rules.map((rule) => condition(brandId, rule))) ?? sql`true`;

/** How many people who get the brand's newsletters now meet the conditions; null when counting takes too long. */
export async function segmentSize(brandId: string, rules: SegmentRule[]) {
  try {
    return await db.transaction(async (tx) => {
      // Asked with every change on the screen: one nobody waits for any more must not run on.
      await tx.execute(sql`set local statement_timeout = 5000`);
      const { rows } = await tx.execute<{ people: number }>(sql`select count(distinct ${contact.id})::int as people from ${subscription} join ${contact} on ${contact.id} = ${subscription.contactId}
    where ${subscription.listId} in (select l.id from ${mailingList} l where l.brand_id = ${brandId}::uuid) and ${mayGetSql} and ${inSegment(brandId, rules)}`);
      return rows[0].people;
    });
  } catch (error) {
    if (errorCode(error) === "57014") return null;
    throw error;
  }
}

export const listSegments = (brandId?: string) =>
  db
    .select({ id: segment.id, name: segment.name, brandId: segment.brandId, brand: brand.name, rules: segment.rules })
    .from(segment)
    .innerJoin(brand, eq(brand.id, segment.brandId))
    .where(brandId ? eq(segment.brandId, brandId) : undefined)
    .orderBy(asc(sql`lower(${brand.name})`), asc(sql`lower(${segment.name})`));

export async function getSegment(id: string) {
  const [row] = await db.select().from(segment).where(eq(segment.id, id));
  return row ?? null;
}

/** The fields of the brand's subscribers a condition may use: ours, and those their imports brought. */
export async function segmentFields(brandId: string) {
  const { rows } = await db.execute<{ key: string }>(sql`select distinct jsonb_object_keys(${contact.customFields}) as key from ${contact} where ${contact.id} in (select s.contact_id from ${subscription} s join ${mailingList} l on l.id = s.list_id where l.brand_id = ${brandId}::uuid) order by 1 limit 100`);
  return [...SEGMENT_FIELDS, ...rows.map((row) => row.key).filter((key) => !SEGMENT_FIELDS.includes(key))];
}

export async function saveSegment(memberId: string, target: { id: string } | { brandId: string }, input: { name: string; rules: SegmentRule[] }, allowed: Allowed): Promise<Result<{ id: string }>> {
  try {
    return await db.transaction(async (tx): Promise<Result<{ id: string }>> => {
      if (!(await allowed(tx))) return { ok: false, error: "unauthorized" };
      const brandId = "brandId" in target ? target.brandId : (await tx.select({ brandId: segment.brandId }).from(segment).where(eq(segment.id, target.id)))[0]?.brandId;
      const [owner] = brandId ? await tx.select({ id: brand.id }).from(brand).where(eq(brand.id, brandId)).for("no key update") : [];
      if (!owner) return { ok: false, error: "not_found" };
      const lists = new Set((await tx.select({ id: mailingList.id }).from(mailingList).where(eq(mailingList.brandId, owner.id))).map((l) => l.id));
      if (input.rules.some((rule) => rule.kind === "list" && !lists.has(rule.listId))) return { ok: false, error: "segment_invalid" };
      if ("brandId" in target && (await tx.$count(segment, eq(segment.brandId, owner.id))) >= MAX_SEGMENTS) return { ok: false, error: "too_many_segments" };
      const [row] =
        "id" in target
          ? await tx.update(segment).set({ ...input, updatedAt: new Date() }).where(eq(segment.id, target.id)).returning({ id: segment.id })
          : await tx.insert(segment).values({ ...input, brandId: owner.id, createdById: memberId }).returning({ id: segment.id });
      // Whoever is about to start one with it has seen other people.
      if (row) await tx.update(newsletter).set({ updatedAt: new Date() }).where(and(eq(newsletter.segmentId, row.id), eq(newsletter.status, "draft")));
      return row ? { ok: true, id: row.id } : { ok: false, error: "not_found" };
    });
  } catch (error) {
    if (isUniqueViolation(error)) return { ok: false, error: "segment_exists" };
    throw error;
  }
}

/** One a newsletter uses stays, also one that was sent: cancelled or copied, it would go to everybody. */
export async function deleteSegment(id: string, allowed: Allowed): Promise<Result> {
  try {
    return await db.transaction(async (tx: Parameters<Allowed>[0]): Promise<Result> => {
      if (!(await allowed(tx))) return { ok: false, error: "unauthorized" };
      const [row] = await tx.delete(segment).where(eq(segment.id, id)).returning({ id: segment.id });
      return row ? { ok: true } : { ok: false, error: "not_found" };
    });
  } catch (error) {
    if (isForeignKeyViolation(error)) return { ok: false, error: "segment_in_use" };
    throw error;
  }
}
