import { and, eq, sql } from "drizzle-orm";
import { campaign, contact, mailbox, mediaAsset, memberMessage, reply, valueDraft } from "@/db/schema";
import { readyLine, valuesFor } from "@/lib/campaigns";
import { toStorable } from "@/lib/contact-import";
import { blockedAddresses } from "@/lib/contacts";
import { db, type Executor } from "@/lib/db";
import { type ReplyCategory, writeValueOpening } from "@/lib/reply-ai";
import { textForAi } from "@/lib/reply-parse";
import type { Result } from "@/lib/team";
import { renderTemplate } from "@/lib/template";

/** Replies that get a value message offered (feature 020); "unsubscribe" never does. */
export const VALUE_CATEGORIES: readonly ReplyCategory[] = ["not_interested", "not_now"];
export type ValueOpener = typeof writeValueOpening;

const declined = (category: string | null): category is ReplyCategory => VALUE_CATEGORIES.includes(category as ReplyCategory);

/** Raw SQL for list queries: the reply has a value message waiting for a member. */
export const valuePendingSql = sql<boolean>`exists (select 1 from ${valueDraft} where reply_id = "reply"."id" and status = 'pending')`;

/**
 * Prepares the value message after a "no": the campaign's template filled in for the contact, opened by one
 * AI sentence about their reply (left out when AI is off or fails). Once per contact and campaign; never for
 * blocked addresses. Nothing is sent here: a member sends or dismisses it from the conversation.
 */
export async function offerValue(replyId: string, opener: ValueOpener = writeValueOpening) {
  const [row] = await db
    .select({ reply, person: contact, template: campaign.valueBody, senderName: mailbox.displayName })
    .from(reply)
    .innerJoin(contact, eq(contact.id, reply.contactId))
    .innerJoin(campaign, eq(campaign.id, reply.campaignId))
    .leftJoin(mailbox, eq(mailbox.id, reply.mailboxId))
    .where(and(eq(reply.id, replyId), eq(reply.kind, "reply")));
  const category = row?.reply.category ?? null;
  if (!row?.template || !row.reply.campaignId || !declined(category)) return;
  const campaignId = row.reply.campaignId;
  const [existing] = await db.select({ id: valueDraft.id }).from(valueDraft).where(and(eq(valueDraft.campaignId, campaignId), eq(valueDraft.contactId, row.person.id)));
  if (existing) return;
  if ((await blockedAddresses([row.person.email, row.reply.fromEmail])).size > 0) return;
  const values = valuesFor(row.person, row.senderName, await readyLine(campaignId, row.person.id));
  const text = renderTemplate(row.template, values, `${row.person.id}:value`).text.trim();
  // Only the template goes to the AI, not the filled-in text: no names or addresses.
  const opening = await opener({ replyText: textForAi(row.reply.body), category, template: row.template });
  const body = toStorable([opening.ok ? opening.value : "", text].filter(Boolean).join("\n\n")).slice(0, 10_000);
  await db.insert(valueDraft).values({ campaignId, contactId: row.person.id, replyId, body }).onConflictDoNothing();
  // The category may have changed during the AI call: a "yes" meanwhile withdraws the offer again.
  const [now] = await db.select({ category: reply.category }).from(reply).where(eq(reply.id, replyId));
  if (!declined(now?.category ?? null)) await withdrawValue(replyId);
}

/**
 * A changed category takes back a value message nobody has sent or dismissed yet. A draft with a send
 * reserved (under way, or with an unclear outcome) stays, so the contact is never offered it twice.
 */
export async function withdrawValue(replyId: string, on: Executor = db) {
  await on
    .delete(valueDraft)
    .where(and(eq(valueDraft.replyId, replyId), eq(valueDraft.status, "pending"), sql`not exists (select 1 from ${memberMessage} where id = "value_draft"."id")`));
}

export async function dismissValue(id: string, memberId: string): Promise<Result> {
  const [row] = await db
    .update(valueDraft)
    .set({ status: "dismissed", decidedById: memberId, decidedAt: new Date() })
    // A send already under way (the draft's id reserved as a member message) cannot be dismissed any more.
    .where(and(eq(valueDraft.id, id), eq(valueDraft.status, "pending"), sql`not exists (select 1 from ${memberMessage} where id = ${id} and status in ('sending', 'sent'))`))
    .returning({ id: valueDraft.id });
  return row ? { ok: true } : { ok: false, error: "not_found" };
}

/** The value message waiting for this reply, with the campaign's current meme and PDF. */
export async function pendingValue(replyId: string) {
  const [row] = await db
    .select({ id: valueDraft.id, body: valueDraft.body, imageId: campaign.valueImageId, attachmentId: campaign.valueAttachmentId })
    .from(valueDraft)
    .innerJoin(campaign, eq(campaign.id, valueDraft.campaignId))
    .where(and(eq(valueDraft.replyId, replyId), eq(valueDraft.status, "pending")));
  if (!row) return null;
  const media = async (id: string | null) => {
    if (!id) return null;
    const [m] = await db.select({ id: mediaAsset.id, name: mediaAsset.name, alt: mediaAsset.alt, size: mediaAsset.size }).from(mediaAsset).where(eq(mediaAsset.id, id));
    return m ?? null;
  };
  const [image, attachment] = await Promise.all([media(row.imageId), media(row.attachmentId)]);
  return { id: row.id, body: row.body, image: image && { id: image.id, alt: image.alt ?? "" }, attachment: attachment && { id: attachment.id, name: attachment.name, size: attachment.size } };
}
