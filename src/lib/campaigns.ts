import { and, asc, count, eq, ilike, inArray, notInArray, or, sql, type SQL } from "drizzle-orm";
import {
  campaign,
  campaignContact,
  campaignList,
  campaignMailbox,
  campaignStep,
  campaignVariant,
  contact,
  contactList,
  contactListMember,
  mailbox,
  personalization,
  product,
  sentMessage,
  sequenceTemplate,
  type TemplateStep,
  user,
} from "@/db/schema";
import { addressQuery } from "@/lib/contact-import";
import { blockedSql, coldSql } from "@/lib/contacts";
import { inTalksSql } from "@/lib/deals";
import { db, type Executor, type Tx } from "@/lib/db";
import { imageAlts, mediaExists } from "@/lib/media";
import { AI_FIELDS, aiLineUsage, CONTACT_FIELDS, checkTemplate, renderTemplate, SENDER_FIELDS, type TemplateIssue, toSubjectLine } from "@/lib/template";
import { type Allowed, isUniqueViolation, type Result } from "@/lib/team";

export type ProductInput = { name: string; description: string; url: string | null; benefits: string | null; leadMagnet: string | null; proof: string | null };
export type ScheduleInput = {
  timeZone: string;
  sendDays: number[];
  windowStart: number;
  windowEnd: number;
  dailyNewLimit: number;
  businessDays: boolean;
  stopOnCompanyReply: boolean;
};
export type SequenceInput = { id?: string; delayDays: number; variants: { id?: string; subject: string; body: string; imageId?: string | null }[] }[];
export type ValueMessageInput = { body: string | null; imageId: string | null; attachmentId: string | null };

// ---- Products

export function listProducts() {
  return db
    .select({
      id: product.id,
      name: product.name,
      description: product.description,
      url: product.url,
      campaigns: sql<number>`(select count(*)::int from ${campaign} c where c.product_id = "product"."id")`,
    })
    .from(product)
    .orderBy(asc(sql`lower(${product.name})`));
}

export async function getProduct(id: string) {
  const [row] = await db.select().from(product).where(eq(product.id, id));
  return row ?? null;
}

export async function saveProduct(actorId: string, id: string | null, input: ProductInput): Promise<Result<{ id: string }>> {
  try {
    if (id === null) {
      const [row] = await db.insert(product).values({ ...input, createdById: actorId }).returning({ id: product.id });
      return { ok: true, id: row.id };
    }
    const [row] = await db.update(product).set({ ...input, updatedAt: new Date() }).where(eq(product.id, id)).returning({ id: product.id });
    return row ? { ok: true, id: row.id } : { ok: false, error: "not_found" };
  } catch (error) {
    if (isUniqueViolation(error)) return { ok: false, error: "product_exists" };
    throw error;
  }
}

/** Campaigns keep running without a product (the reference is set to null). */
export async function deleteProduct(id: string): Promise<Result> {
  const [row] = await db.delete(product).where(eq(product.id, id)).returning({ id: product.id });
  return row ? { ok: true } : { ok: false, error: "not_found" };
}

// ---- Campaigns

export async function createCampaign(actorId: string, name: string, productId: string | null): Promise<Result<{ id: string }>> {
  if (productId && !(await getProduct(productId))) return { ok: false, error: "invalid_product" };
  return db.transaction(async (tx) => {
    const [row] = await tx.insert(campaign).values({ name, productId, createdById: actorId }).returning({ id: campaign.id });
    // Start with an empty first step so the editor has something to fill.
    const [step] = await tx.insert(campaignStep).values({ campaignId: row.id, position: 0, delayDays: 0 }).returning({ id: campaignStep.id });
    await tx.insert(campaignVariant).values({ stepId: step.id, position: 0 });
    return { ok: true as const, id: row.id };
  });
}

/** Not one that has sent: a later "remove me" is recognised by the record of the message it answers. */
export async function deleteCampaign(id: string): Promise<Result> {
  const [row] = await db
    .delete(campaign)
    .where(and(eq(campaign.id, id), sql`not exists (select 1 from ${sentMessage} s where s.campaign_id = "campaign"."id" and s.status <> 'failed')`))
    .returning({ id: campaign.id });
  if (row) return { ok: true };
  return { ok: false, error: (await db.$count(campaign, eq(campaign.id, id))) ? "campaign_sent" : "not_found" };
}

export async function updateCampaignSettings(
  id: string,
  input: { name: string; productId: string | null; audience: string | null; unsubscribeText: string | null },
): Promise<Result> {
  if (input.productId && !(await getProduct(input.productId))) return { ok: false, error: "invalid_product" };
  const [row] = await db.update(campaign).set({ ...input, updatedAt: new Date() }).where(eq(campaign.id, id)).returning({ id: campaign.id });
  return row ? { ok: true } : { ok: false, error: "not_found" };
}

export async function saveSchedule(id: string, input: ScheduleInput): Promise<Result> {
  const [row] = await db
    .update(campaign)
    .set({ ...input, sendDays: [...new Set(input.sendDays)].sort(), updatedAt: new Date() })
    .where(eq(campaign.id, id))
    .returning({ id: campaign.id });
  return row ? { ok: true } : { ok: false, error: "not_found" };
}

/** What a campaign that sends, or has sent and may go on, writes next goes out through every mailbox it lists. */
const sendsSql = sql<boolean>`("campaign"."status" = 'active' or exists (select 1 from ${sentMessage} s where s.campaign_id = "campaign"."id" and s.status <> 'failed'))`;

/** Another mailbox of such a campaign takes `allowed`: the member's own password. Held until the end, so that no launch comes in between. */
async function mayAddMailbox(tx: Tx, id: string, allowed?: Allowed): Promise<Result> {
  const [row] = await tx.select({ sends: sendsSql }).from(campaign).where(eq(campaign.id, id)).for("update");
  if (!row?.sends) return { ok: true };
  if (!allowed) return { ok: false, error: "own_password_required" };
  return (await allowed(tx)) ? { ok: true } : { ok: false, error: "unauthorized" };
}

export async function saveAudience(id: string, listIds: string[], mailboxIds: string[], allowed?: Allowed): Promise<Result> {
  const [found] = await db.select({ id: campaign.id }).from(campaign).where(eq(campaign.id, id));
  if (!found) return { ok: false, error: "not_found" };
  const lists = listIds.length ? await db.select({ id: contactList.id }).from(contactList).where(inArray(contactList.id, listIds)) : [];
  if (lists.length !== new Set(listIds).size) return { ok: false, error: "invalid_list" };
  const boxes = mailboxIds.length ? await db.select({ id: mailbox.id }).from(mailbox).where(inArray(mailbox.id, mailboxIds)) : [];
  if (boxes.length !== new Set(mailboxIds).size) return { ok: false, error: "invalid_mailbox" };
  return db.transaction(async (tx): Promise<Result> => {
    const had = new Set((await tx.select({ id: campaignMailbox.mailboxId }).from(campaignMailbox).where(eq(campaignMailbox.campaignId, id))).map((m) => m.id));
    const may = boxes.some((m) => !had.has(m.id)) ? await mayAddMailbox(tx, id, allowed) : ({ ok: true } as const);
    if (!may.ok) return may;
    await tx.delete(campaignList).where(eq(campaignList.campaignId, id));
    await tx.delete(campaignMailbox).where(eq(campaignMailbox.campaignId, id));
    if (lists.length) await tx.insert(campaignList).values(lists.map((l) => ({ campaignId: id, listId: l.id })));
    if (boxes.length) await tx.insert(campaignMailbox).values(boxes.map((m) => ({ campaignId: id, mailboxId: m.id })));
    await tx.update(campaign).set({ updatedAt: new Date() }).where(eq(campaign.id, id));
    return { ok: true };
  });
}

/** Conversations a mailbox began and has not finished: taken out of the campaign, it leaves them to another one. */
const begunSql = (mailboxId: SQL) => sql<number>`(select count(*)::int from ${campaignContact} cc where cc.campaign_id = "campaign"."id" and cc.mailbox_id = ${mailboxId} and cc.status = 'active' and cc.next_step > 0)`;

/** Whether adding a mailbox takes the own password (`mayAddMailbox`), for the form. */
export async function campaignSends(id: string) {
  const [row] = await db.select({ sends: sendsSql }).from(campaign).where(eq(campaign.id, id));
  return row?.sends ?? false;
}

export async function begunByMailbox(campaignId: string) {
  const rows = await db
    .select({ id: campaignMailbox.mailboxId, begun: begunSql(sql`"campaign_mailbox"."mailbox_id"`) })
    .from(campaignMailbox)
    .innerJoin(campaign, eq(campaign.id, campaignMailbox.campaignId))
    .where(eq(campaign.id, campaignId));
  return Object.fromEntries(rows.map((r) => [r.id, r.begun]));
}

/** Every campaign, marking those that send from this mailbox (feature 021: assigning from the mailbox page). */
export async function mailboxCampaigns(mailboxId: string) {
  return db
    .select({
      id: campaign.id,
      name: campaign.name,
      status: campaign.status,
      sends: sendsSql,
      assigned: sql<boolean>`exists (select 1 from ${campaignMailbox} cm where cm.campaign_id = "campaign"."id" and cm.mailbox_id = ${mailboxId})`,
      // What another mailbox of the campaign would take over; none when this is the only one.
      begun: sql<number>`case when exists (select 1 from ${campaignMailbox} cm where cm.campaign_id = "campaign"."id" and cm.mailbox_id <> ${mailboxId}) then ${begunSql(sql`${mailboxId}`)} else 0 end`,
    })
    .from(campaign)
    .orderBy(asc(sql`lower(${campaign.name})`));
}

/** Adds a mailbox to a campaign's sending mailboxes or takes it out; same effect as the campaign's checkbox. */
export async function setCampaignMailbox(campaignId: string, mailboxId: string, assigned: boolean, allowed?: Allowed): Promise<Result> {
  const [[found], [box]] = await Promise.all([
    db.select({ id: campaign.id }).from(campaign).where(eq(campaign.id, campaignId)),
    db.select({ id: mailbox.id }).from(mailbox).where(eq(mailbox.id, mailboxId)),
  ]);
  if (!found || !box) return { ok: false, error: "not_found" };
  return db.transaction(async (tx): Promise<Result> => {
    const may = assigned ? await mayAddMailbox(tx, campaignId, allowed) : ({ ok: true } as const);
    if (!may.ok) return may;
    if (assigned) await tx.insert(campaignMailbox).values({ campaignId, mailboxId }).onConflictDoNothing();
    else await tx.delete(campaignMailbox).where(and(eq(campaignMailbox.campaignId, campaignId), eq(campaignMailbox.mailboxId, mailboxId)));
    await tx.update(campaign).set({ updatedAt: new Date() }).where(eq(campaign.id, campaignId));
    return { ok: true };
  });
}

/**
 * Saves the whole sequence, keeping the ids of steps and variants that still exist (sends and statistics
 * refer to them) and inserting or deleting the rest, in one transaction. Ids from another campaign are refused.
 */
export async function saveSequence(id: string, steps: SequenceInput): Promise<Result> {
  // A meme in the first message hurts deliverability most: the thread has to exist first.
  if (steps[0]?.variants.some((v) => v.imageId)) return { ok: false, error: "meme_first_step" };
  if (!(await mediaExists(steps.flatMap((s) => s.variants.flatMap((v) => (v.imageId ? [v.imageId] : []))), "image"))) return { ok: false, error: "invalid_media" };
  return db.transaction(async (tx) => {
    const [found] = await tx.select({ id: campaign.id }).from(campaign).where(eq(campaign.id, id)).for("update");
    if (!found) return { ok: false as const, error: "not_found" };
    const existingSteps = await tx.select({ id: campaignStep.id }).from(campaignStep).where(eq(campaignStep.campaignId, id));
    const stepIds = new Set(existingSteps.map((s) => s.id));
    const existingVariants = stepIds.size
      ? await tx.select({ id: campaignVariant.id, stepId: campaignVariant.stepId }).from(campaignVariant).where(inArray(campaignVariant.stepId, [...stepIds]))
      : [];
    const variantStep = new Map(existingVariants.map((v) => [v.id, v.stepId]));
    const seen = new Set<string>();
    for (const step of steps) {
      if (step.id && (!stepIds.has(step.id) || seen.has(step.id))) return { ok: false as const, error: "invalid_sequence" };
      if (step.id) seen.add(step.id);
      for (const v of step.variants) {
        if (!v.id) continue;
        // A kept variant must stay on its own kept step: no moving, no borrowing from other campaigns.
        if (!step.id || variantStep.get(v.id) !== step.id || seen.has(v.id)) return { ok: false as const, error: "invalid_sequence" };
        seen.add(v.id);
      }
    }

    const keptSteps = steps.flatMap((s) => (s.id ? [s.id] : []));
    await tx.delete(campaignStep).where(and(eq(campaignStep.campaignId, id), keptSteps.length ? notInArray(campaignStep.id, keptSteps) : undefined));
    for (const [position, step] of steps.entries()) {
      const delayDays = position === 0 ? 0 : step.delayDays;
      let stepId = step.id;
      if (stepId) await tx.update(campaignStep).set({ position, delayDays }).where(eq(campaignStep.id, stepId));
      else [{ id: stepId }] = await tx.insert(campaignStep).values({ campaignId: id, position, delayDays }).returning({ id: campaignStep.id });
      const keptVariants = step.variants.flatMap((v) => (v.id ? [v.id] : []));
      await tx
        .delete(campaignVariant)
        .where(and(eq(campaignVariant.stepId, stepId), keptVariants.length ? notInArray(campaignVariant.id, keptVariants) : undefined));
      for (const [vPosition, v] of step.variants.entries()) {
        if (v.id) {
          await tx
            .update(campaignVariant)
            .set({ position: vPosition, subject: v.subject, body: v.body, imageId: v.imageId ?? null })
            .where(and(eq(campaignVariant.id, v.id), eq(campaignVariant.stepId, stepId)));
        }
        else await tx.insert(campaignVariant).values({ stepId, position: vPosition, subject: v.subject, body: v.body, imageId: v.imageId ?? null });
      }
    }
    await tx.update(campaign).set({ updatedAt: new Date() }).where(eq(campaign.id, id));
    return { ok: true as const };
  });
}

export async function getSequence(id: string, on: Executor = db) {
  return (await getSequences([id], on)).get(id) ?? [];
}

type Sequence = { id: string; delayDays: number; variants: { id: string; subject: string; body: string; imageId: string | null }[] }[];

/** Steps with their variants for several campaigns in one query. */
export async function getSequences(ids: string[], on: Executor = db) {
  const sequences = new Map<string, Sequence>();
  if (ids.length === 0) return sequences;
  const rows = await on
    .select({
      campaignId: campaignStep.campaignId,
      stepId: campaignStep.id,
      delayDays: campaignStep.delayDays,
      variantId: campaignVariant.id,
      subject: campaignVariant.subject,
      body: campaignVariant.body,
      imageId: campaignVariant.imageId,
    })
    .from(campaignStep)
    .leftJoin(campaignVariant, eq(campaignVariant.stepId, campaignStep.id))
    .where(inArray(campaignStep.campaignId, ids))
    .orderBy(asc(campaignStep.campaignId), asc(campaignStep.position), asc(campaignVariant.position));
  for (const r of rows) {
    let steps = sequences.get(r.campaignId);
    if (!steps) sequences.set(r.campaignId, (steps = []));
    let step = steps.at(-1);
    if (step?.id !== r.stepId) steps.push((step = { id: r.stepId, delayDays: r.delayDays, variants: [] }));
    if (r.variantId) step.variants.push({ id: r.variantId, subject: r.subject ?? "", body: r.body ?? "", imageId: r.imageId });
  }
  return sequences;
}

/** The message offered after a "no": its template (null switches it off), meme and PDF. */
export async function saveValueMessage(id: string, input: ValueMessageInput): Promise<Result> {
  if (input.imageId && !(await mediaExists([input.imageId], "image"))) return { ok: false, error: "invalid_media" };
  if (input.attachmentId && !(await mediaExists([input.attachmentId], "pdf"))) return { ok: false, error: "invalid_media" };
  const [row] = await db
    .update(campaign)
    .set({ valueBody: input.body, valueImageId: input.imageId, valueAttachmentId: input.attachmentId, updatedAt: new Date() })
    .where(eq(campaign.id, id))
    .returning({ id: campaign.id });
  return row ? { ok: true } : { ok: false, error: "not_found" };
}

/**
 * A new draft with the campaign's settings, sequence (variants and memes), value message, personalisation
 * settings, schedule and mailboxes. Lists are not copied, so nobody is enrolled; generated lines stay behind.
 */
export async function duplicateCampaign(actorId: string, id: string, suffix: string): Promise<Result<{ id: string }>> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(campaign).where(eq(campaign.id, id));
    if (!row) return { ok: false as const, error: "not_found" };
    const [copy] = await tx
      .insert(campaign)
      .values({
        name: row.name.slice(0, Math.max(1, 120 - suffix.length)) + suffix,
        productId: row.productId,
        audience: row.audience,
        unsubscribeText: row.unsubscribeText,
        timeZone: row.timeZone,
        sendDays: row.sendDays,
        windowStart: row.windowStart,
        windowEnd: row.windowEnd,
        dailyNewLimit: row.dailyNewLimit,
        businessDays: row.businessDays,
        stopOnCompanyReply: row.stopOnCompanyReply,
        personalizationPrompt: row.personalizationPrompt,
        personalizationSources: row.personalizationSources,
        valueBody: row.valueBody,
        valueImageId: row.valueImageId,
        valueAttachmentId: row.valueAttachmentId,
        createdById: actorId,
      })
      .returning({ id: campaign.id });
    const steps = await tx.select().from(campaignStep).where(eq(campaignStep.campaignId, id)).orderBy(asc(campaignStep.position));
    const variants = steps.length
      ? await tx.select().from(campaignVariant).where(inArray(campaignVariant.stepId, steps.map((s) => s.id))).orderBy(asc(campaignVariant.position))
      : [];
    for (const step of steps) {
      const [inserted] = await tx.insert(campaignStep).values({ campaignId: copy.id, position: step.position, delayDays: step.delayDays }).returning({ id: campaignStep.id });
      const own = variants.filter((v) => v.stepId === step.id);
      if (own.length) await tx.insert(campaignVariant).values(own.map((v) => ({ stepId: inserted.id, position: v.position, subject: v.subject, body: v.body, imageId: v.imageId })));
    }
    const boxes = await tx.select({ mailboxId: campaignMailbox.mailboxId }).from(campaignMailbox).where(eq(campaignMailbox.campaignId, id));
    if (boxes.length) await tx.insert(campaignMailbox).values(boxes.map((b) => ({ campaignId: copy.id, mailboxId: b.mailboxId })));
    return { ok: true as const, id: copy.id };
  });
}

// ---- Sequence templates

/** Names only: steps are loaded when a template is used (they can be large). */
export function listSequenceTemplates() {
  return db
    .select({ id: sequenceTemplate.id, name: sequenceTemplate.name, steps: sql<number>`jsonb_array_length(${sequenceTemplate.steps})::int`, createdAt: sequenceTemplate.createdAt, createdBy: user.name })
    .from(sequenceTemplate)
    .leftJoin(user, eq(user.id, sequenceTemplate.createdById))
    .orderBy(asc(sql`lower(${sequenceTemplate.name})`));
}

export async function getSequenceTemplate(id: string) {
  const [row] = await db.select({ name: sequenceTemplate.name, steps: sequenceTemplate.steps }).from(sequenceTemplate).where(eq(sequenceTemplate.id, id));
  return row ?? null;
}

export const MAX_TEMPLATES = 100;

/** Saves steps, variants and memes under a unique name (case-insensitive); the first step never has a meme. */
export async function saveSequenceTemplate(actorId: string, name: string, steps: TemplateStep[]): Promise<Result<{ id: string }>> {
  const [{ total }] = await db.select({ total: count() }).from(sequenceTemplate);
  if (total >= MAX_TEMPLATES) return { ok: false, error: "templates_full" };
  if (steps[0]?.variants.some((v) => v.imageId)) return { ok: false, error: "meme_first_step" };
  if (!(await mediaExists(steps.flatMap((s) => s.variants.flatMap((v) => (v.imageId ? [v.imageId] : []))), "image"))) return { ok: false, error: "invalid_media" };
  try {
    const [row] = await db
      .insert(sequenceTemplate)
      .values({ name, steps: steps.map((s, i) => ({ delayDays: i === 0 ? 0 : s.delayDays, variants: s.variants })), createdById: actorId })
      .returning({ id: sequenceTemplate.id });
    return { ok: true, id: row.id };
  } catch (error) {
    if (isUniqueViolation(error)) return { ok: false, error: "template_exists" };
    throw error;
  }
}

export async function deleteSequenceTemplate(id: string): Promise<Result> {
  const [row] = await db.delete(sequenceTemplate).where(eq(sequenceTemplate.id, id)).returning({ id: sequenceTemplate.id });
  return row ? { ok: true } : { ok: false, error: "not_found" };
}

export async function getCampaign(id: string) {
  const [row] = await db.select().from(campaign).where(eq(campaign.id, id));
  if (!row) return null;
  const [lists, mailboxes, steps] = await Promise.all([
    db.select({ id: campaignList.listId }).from(campaignList).where(eq(campaignList.campaignId, id)),
    db.select({ id: campaignMailbox.mailboxId }).from(campaignMailbox).where(eq(campaignMailbox.campaignId, id)),
    getSequence(id),
  ]);
  return { ...row, listIds: lists.map((l) => l.id), mailboxIds: mailboxes.map((m) => m.id), steps };
}

// ---- Audience

/** Everyone a campaign writes to, blocked or not: its lists, and people a connected app put in it, who are on no list. */
const membersSql = sql`(select cl.campaign_id, m.contact_id from ${campaignList} cl join ${contactListMember} m on m.list_id = cl.list_id union select cc.campaign_id, cc.contact_id from ${campaignContact} cc where cc.origin_kind = 'connection')`;

/** Those of them that can be emailed: valid address, not blocked, counted once. */
export function audienceWhere(campaignId: string) {
  return and(
    sql`"contact"."id" in (select a.contact_id from ${membersSql} a where a.campaign_id = ${campaignId}::uuid)`,
    eq(contact.emailStatus, "valid"),
    sql`not ${blockedSql}`,
    sql`not ${inTalksSql}`,
    coldSql,
  );
}

export async function audienceSize(campaignId: string) {
  const [{ total }] = await db.select({ total: count() }).from(contact).where(audienceWhere(campaignId));
  return total;
}

/** People on the campaign's lists it leaves out because they only signed up to a newsletter. */
export async function subscribersLeftOut(campaignId: string) {
  const [{ total }] = await db.select({ total: count() }).from(contact).where(and(sql`"contact"."id" in (select a.contact_id from ${membersSql} a where a.campaign_id = ${campaignId}::uuid)`, eq(contact.newsletterOnly, true)));
  return total;
}

export async function searchAudience(campaignId: string, q: string) {
  const like = (text: string) => `%${text.replace(/[\\%_]/g, "\\$&")}%`;
  const pattern = like(q);
  return db
    .select({ id: contact.id, email: contact.email, firstName: contact.firstName, lastName: contact.lastName, company: contact.company })
    .from(contact)
    .where(and(audienceWhere(campaignId), q ? or(ilike(contact.email, like(addressQuery(q))), ilike(contact.firstName, pattern), ilike(contact.lastName, pattern), ilike(contact.company, pattern)) : undefined))
    .orderBy(asc(contact.email))
    .limit(20);
}

/** Variables a template may use: contact fields, the sender, and custom keys present on the campaign's lists. */
export async function knownVariables(campaignId: string) {
  const rows = await db.execute<{ key: string }>(
    sql`select distinct jsonb_object_keys(c.custom_fields) as key from ${contact} c join ${contactListMember} m on m.contact_id = c.id join ${campaignList} cl on cl.list_id = m.list_id where cl.campaign_id = ${campaignId}`,
  );
  return new Set<string>([...CONTACT_FIELDS, ...SENDER_FIELDS, ...AI_FIELDS, ...rows.rows.map((r) => r.key)]);
}

const FIELD_COLUMNS = {
  firstName: contact.firstName,
  lastName: contact.lastName,
  company: contact.company,
  title: contact.title,
  website: contact.website,
  phone: contact.phone,
  email: contact.email,
} as const;

/** How many audience contacts have no value for each variable (variables with a fallback are not counted). */
export async function missingValueCounts(campaignId: string, variables: string[]) {
  const result: { name: string; missing: number }[] = [];
  for (const name of variables) {
    if (name === "senderName" || name === "aiLine") continue;
    const column = Object.hasOwn(FIELD_COLUMNS, name) ? FIELD_COLUMNS[name as keyof typeof FIELD_COLUMNS] : undefined;
    const empty = column ? sql`coalesce(trim(${column}), '') = ''` : sql`coalesce(trim(${contact.customFields} ->> ${name}), '') = ''`;
    const [{ total }] = await db.select({ total: count() }).from(contact).where(and(audienceWhere(campaignId), empty));
    if (total > 0) result.push({ name, missing: total });
  }
  return result;
}

// ---- Readiness and preview

export type ReadinessItem = { key: string; ok: boolean; required: boolean; params?: Record<string, string | number> };

/** The required checks every readiness view shares: steps, templates, audience, mailboxes. */
function baseReadiness(steps: Sequence, known: Set<string>, size: number, boxes: { paused: boolean; status: string }[], productId: string | null) {
  const issues: TemplateIssue[] = [];
  const withoutFallback = new Set<string>();
  for (const step of steps) {
    for (const v of step.variants) {
      for (const text of [v.subject, v.body]) {
        const checked = checkTemplate(text, known);
        issues.push(...checked.issues);
        for (const variable of checked.variables) if (!variable.fallback) withoutFallback.add(variable.name);
      }
    }
  }
  const working = boxes.filter((b) => !b.paused && b.status === "ok").length;
  const items: ReadinessItem[] = [
    { key: "steps", ok: steps.length > 0, required: true },
    { key: "firstSubject", ok: Boolean(steps[0]?.variants.every((v) => v.subject.trim())), required: true },
    { key: "bodies", ok: steps.every((s) => s.variants.length > 0 && s.variants.every((v) => v.body.trim())), required: true },
    { key: "templates", ok: issues.length === 0, required: true, params: { count: issues.length } },
    { key: "audience", ok: size > 0, required: true, params: { count: size } },
    { key: "mailboxes", ok: working > 0, required: true, params: { count: working, total: boxes.length } },
    { key: "product", ok: productId !== null, required: false },
  ];
  if (working < boxes.length) items.push({ key: "brokenMailboxes", ok: false, required: false, params: { count: boxes.length - working } });
  return { items, withoutFallback, lineUsage: aiLineUsage(steps.flatMap((s) => s.variants.flatMap((v) => [v.subject, v.body]))) };
}

/** Contacts in the audience still without a personalization row, and failed rows. */
async function lineCounts(campaignId: string) {
  const [[{ missing }], [{ failed }]] = await Promise.all([
    db
      .select({ missing: count() })
      .from(contact)
      .where(and(audienceWhere(campaignId), sql`not exists (select 1 from ${personalization} p where p.campaign_id = ${campaignId} and p.contact_id = "contact"."id")`)),
    db
      .select({ failed: count() })
      .from(personalization)
      .where(and(eq(personalization.campaignId, campaignId), eq(personalization.status, "failed"))),
  ]);
  return { missing, failed };
}

export async function getReadiness(campaignId: string) {
  const data = await getCampaign(campaignId);
  if (!data) return null;
  const [known, size, leftOut, boxes] = await Promise.all([
    knownVariables(campaignId),
    audienceSize(campaignId),
    subscribersLeftOut(campaignId),
    data.mailboxIds.length
      ? db.select({ paused: mailbox.paused, status: mailbox.status }).from(mailbox).where(inArray(mailbox.id, data.mailboxIds))
      : Promise.resolve([]),
  ]);
  const { items, withoutFallback, lineUsage } = baseReadiness(data.steps, known, size, boxes, data.productId);
  if (leftOut > 0) items.push({ key: "newsletterOnly", ok: false, required: false, params: { count: leftOut } });
  if (lineUsage !== "none") {
    // Every audience contact needs a requested line; failed lines block only where no fallback covers them.
    const { missing, failed } = await lineCounts(campaignId);
    items.push({ key: "personalization", ok: missing === 0, required: true, params: { count: missing } });
    if (lineUsage === "required" && failed > 0) items.push({ key: "personalizationFailed", ok: false, required: false, params: { count: failed } });
  }
  for (const m of await missingValueCounts(campaignId, [...withoutFallback].filter((n) => known.has(n)))) {
    items.push({ key: "missingValues", ok: false, required: false, params: { name: m.name, count: m.missing } });
  }
  return { ready: items.every((i) => i.ok || !i.required), items, audience: size, leftOut };
}

type ContactRow = typeof contact.$inferSelect;

/** Template values for one recipient; standard fields win over custom keys with the same name. */
export function valuesFor(person: ContactRow, senderName: string | null, line: string | null = null) {
  const values = new Map<string, string>(Object.entries(person.customFields));
  for (const [name, column] of Object.entries({
    firstName: person.firstName,
    lastName: person.lastName,
    company: person.company,
    title: person.title,
    website: person.website,
    phone: person.phone,
    email: person.email,
  })) {
    if (column) values.set(name, column);
  }
  if (senderName) values.set("senderName", senderName);
  if (line) values.set("aiLine", line);
  return values;
}

/** The contact's ready {{aiLine}} in a campaign, or null. */
export async function readyLine(campaignId: string, contactId: string) {
  const [row] = await db
    .select({ line: personalization.line })
    .from(personalization)
    .where(and(eq(personalization.campaignId, campaignId), eq(personalization.contactId, contactId), eq(personalization.status, "ready")));
  return row?.line ?? null;
}

/**
 * Every step and variant as the contact would receive it from the mailbox: the saved sequence, or `draft`
 * (the editor's unsaved steps) for the live preview.
 */
export async function previewCampaign(campaignId: string, contactId: string, mailboxId: string | null, draft?: SequenceInput) {
  const data = await getCampaign(campaignId);
  if (!data) return null;
  const sequence = draft
    ? draft.map((s, i) => ({
        id: s.id ?? `new-${i}`,
        delayDays: s.delayDays,
        variants: s.variants.map((v, j) => ({ id: v.id ?? `new-${i}-${j}`, subject: v.subject, body: v.body, imageId: v.imageId ?? null })),
      }))
    : data.steps;
  const [person] = await db.select().from(contact).where(and(eq(contact.id, contactId), audienceWhere(campaignId)));
  if (!person) return null;
  const boxId = mailboxId && data.mailboxIds.includes(mailboxId) ? mailboxId : data.mailboxIds[0];
  const [sender] = boxId
    ? await db.select({ email: mailbox.email, displayName: mailbox.displayName, signature: mailbox.signature }).from(mailbox).where(eq(mailbox.id, boxId))
    : [];
  const values = valuesFor(person, sender?.displayName ?? null, await readyLine(campaignId, person.id));
  const alts = await imageAlts(sequence.flatMap((s) => s.variants.flatMap((v) => (v.imageId ? [v.imageId] : []))));
  const firstSubjects = new Map<string, string>();
  const steps = sequence.map((step, index) => ({
    id: step.id,
    delayDays: step.delayDays,
    variants: step.variants.map((v, vIndex) => {
      const seed = `${person.id}:${step.id}:${v.id}`;
      const subject = renderTemplate(v.subject, values, `${seed}:subject`, { markMissing: true });
      const body = renderTemplate(v.body, values, `${seed}:body`, { markMissing: true });
      let subjectLine = toSubjectLine(subject.text);
      if (index === 0) firstSubjects.set(String(vIndex), subjectLine);
      // Follow-ups without their own subject reply in the thread started by step 1 (variant A in the preview).
      if (index > 0 && !subjectLine) subjectLine = `Re: ${firstSubjects.get("0") ?? ""}`;
      const signature = sender?.signature?.trim();
      return {
        id: v.id,
        subject: subjectLine,
        body: body.text,
        signature: signature ?? null,
        image: index > 0 && v.imageId ? { id: v.imageId, alt: alts.get(v.imageId) ?? "" } : null,
        missing: [...new Set([...subject.missing, ...body.missing])],
      };
    }),
  }));
  return { contact: { id: person.id, email: person.email }, sender: sender ? { email: sender.email, displayName: sender.displayName } : null, steps };
}

// ---- Listing

/**
 * The campaigns page: audience sizes for all campaigns in one query, full readiness only for drafts (launched
 * campaigns were ready when they started). Was one readiness check per campaign: thousands of queries per visit.
 */
export async function listCampaigns() {
  const [rows, sizes] = await Promise.all([
    db
      .select({
        id: campaign.id,
        name: campaign.name,
        status: campaign.status,
        product: product.name,
        createdBy: user.name,
        updatedAt: campaign.updatedAt,
        productId: campaign.productId,
        mailboxes: sql<number>`(select count(*)::int from ${campaignMailbox} cm where cm.campaign_id = "campaign"."id")`,
        steps: sql<number>`(select count(*)::int from ${campaignStep} cs where cs.campaign_id = "campaign"."id")`,
      })
      .from(campaign)
      .innerJoin(user, eq(user.id, campaign.createdById))
      .leftJoin(product, eq(product.id, campaign.productId))
      .orderBy(asc(sql`lower(${campaign.name})`)),
    db
      .select({ campaignId: sql<string>`a.campaign_id`, total: count() })
      .from(contact)
      .innerJoin(sql`${membersSql} a`, sql`a.contact_id = "contact"."id"`)
      .where(and(eq(contact.emailStatus, "valid"), sql`not ${blockedSql}`, sql`not ${inTalksSql}`, coldSql))
      .groupBy(sql`a.campaign_id`),
  ]);
  const audience = new Map(sizes.map((r) => [r.campaignId, r.total]));
  const ready = await draftsReady(
    rows.filter((r) => r.status === "draft"),
    audience,
  );
  return rows.map((r) => ({ ...r, audience: audience.get(r.id) ?? 0, ready: r.status === "draft" ? (ready.get(r.id) ?? false) : null }));
}

/** Required readiness of many drafts in four queries (plus one per draft that uses {{aiLine}}). */
async function draftsReady(drafts: { id: string; productId: string | null }[], sizes: Map<string, number>) {
  const ready = new Map<string, boolean>();
  if (drafts.length === 0) return ready;
  const ids = drafts.map((d) => d.id);
  const [sequences, keys, boxes] = await Promise.all([
    getSequences(ids),
    db.execute<{ campaign_id: string; key: string }>(
      sql`select distinct cl.campaign_id, jsonb_object_keys(c.custom_fields) as key from ${contact} c join ${contactListMember} m on m.contact_id = c.id join ${campaignList} cl on cl.list_id = m.list_id where cl.campaign_id in ${ids}`,
    ),
    db
      .select({ campaignId: campaignMailbox.campaignId, paused: mailbox.paused, status: mailbox.status })
      .from(campaignMailbox)
      .innerJoin(mailbox, eq(mailbox.id, campaignMailbox.mailboxId))
      .where(inArray(campaignMailbox.campaignId, ids)),
  ]);
  for (const d of drafts) {
    const known = new Set<string>([...CONTACT_FIELDS, ...SENDER_FIELDS, ...AI_FIELDS, ...keys.rows.filter((k) => k.campaign_id === d.id).map((k) => k.key)]);
    const base = baseReadiness(
      sequences.get(d.id) ?? [],
      known,
      sizes.get(d.id) ?? 0,
      boxes.filter((b) => b.campaignId === d.id),
      d.productId,
    );
    let ok = base.items.every((i) => i.ok || !i.required);
    if (ok && base.lineUsage !== "none") ok = (await lineCounts(d.id)).missing === 0;
    ready.set(d.id, ok);
  }
  return ready;
}

/** Id and name of every campaign, for filter menus. */
export function campaignNames() {
  return db.select({ id: campaign.id, name: campaign.name }).from(campaign).orderBy(asc(sql`lower(${campaign.name})`));
}

/** Lists with their sendable sizes and every mailbox with its state, for the audience section. */
export async function audienceOptions() {
  // One grouped pass over sendable members instead of a count per list.
  const sizes = db
    .select({ listId: contactListMember.listId, size: sql<number>`count(*)::int`.as("size") })
    .from(contactListMember)
    .innerJoin(contact, eq(contact.id, contactListMember.contactId))
    .where(and(eq(contact.emailStatus, "valid"), sql`not ${blockedSql}`, sql`not ${inTalksSql}`, coldSql))
    .groupBy(contactListMember.listId)
    .as("sizes");
  const [lists, boxes] = await Promise.all([
    db
      .select({ id: contactList.id, name: contactList.name, size: sql<number>`coalesce(${sizes.size}, 0)` })
      .from(contactList)
      .leftJoin(sizes, eq(sizes.listId, contactList.id))
      .orderBy(asc(sql`lower(${contactList.name})`)),
    db
      .select({ id: mailbox.id, email: mailbox.email, displayName: mailbox.displayName, paused: mailbox.paused, status: mailbox.status, dailyLimit: mailbox.dailyLimit })
      .from(mailbox)
      .orderBy(asc(mailbox.email)),
  ]);
  return { lists, mailboxes: boxes };
}
