import { randomUUID } from "node:crypto";
import { and, eq, like, not } from "drizzle-orm";
import { campaign, campaignVariant, contact, mailbox, memberMessage, product, reply, sentMessage, valueDraft } from "@/db/schema";
import { normaliseEmail, toStorable } from "@/lib/contact-import";
import { blockedAddresses } from "@/lib/contacts";
import { advanceLead } from "@/lib/crm";
import { type ComposedMessage, DEFAULT_UNSUBSCRIBE_TEXT, type MailAttachment, mailBody, type MessageImage, toDisplayName } from "@/lib/compose-message";
import { loadAttachment, loadImage } from "@/lib/media";
import { db } from "@/lib/db";
import { isWholeAddress } from "@/lib/mail-parse";
import { credentialsOf } from "@/lib/mailbox-credentials";
import type { AiOptions } from "@/lib/openai";
import { draftAnswerToReply, type ReplyCategory } from "@/lib/reply-ai";
import { messageIds, textForAi } from "@/lib/reply-parse";
import { dkimFor, isOneRecipient, type Sender, type SendOutcome, smtpSender, unsubscribeLinkFor, unsubscribeLinks, usedToday } from "@/lib/sending";
import type { Result } from "@/lib/team";
import { toSubjectLine } from "@/lib/template";

export const MAX_REPLY_BODY = 10_000;
const RE_PREFIX = /^(\s*(re|odp|aw|sv|wg|fwd?)\s*:\s*)+/i;

/** The reply being answered, the mailbox it arrived in, and the first campaign message of the thread. */
async function context(replyId: string) {
  const [row] = await db
    .select({ reply, box: mailbox, contactEmail: contact.email })
    .from(reply)
    .innerJoin(mailbox, eq(mailbox.id, reply.mailboxId))
    .innerJoin(contact, eq(contact.id, reply.contactId))
    .where(and(eq(reply.id, replyId), eq(reply.kind, "reply")));
  if (!row) return null;
  const [first] = row.reply.sentMessageId
    ? await db.select({ messageId: sentMessage.messageId, subject: sentMessage.subject, variantId: sentMessage.variantId }).from(sentMessage).where(eq(sentMessage.id, row.reply.sentMessageId))
    : [];
  return { ...row, first: first ?? null };
}

/** Where an answer to this reply goes, for the page and for the sending; null: its From does not say for sure. */
export function answerAddress(fromEmail: string) {
  const to = normaliseEmail(fromEmail);
  // As it was written, too: putting it in order takes away signs we cannot see.
  return isWholeAddress(fromEmail) && isWholeAddress(to) && isOneRecipient(to) ? to : null;
}

/**
 * Sends a member's answer from the mailbox that received the reply, to the address that wrote it, in the
 * same thread. `id` comes from the browser once per draft: the row is reserved before the SMTP call, so a
 * repeated request returns the first outcome instead of sending again; a failed attempt may be retried.
 */
export async function sendMemberReply(
  input: { id: string; replyId: string; body: string; memberId: string; value?: { keepImage: boolean; keepAttachment: boolean } },
  sender: Sender = smtpSender,
): Promise<Result> {
  const body = toStorable(input.body).trim();
  if (!body || body.length > MAX_REPLY_BODY) return { ok: false, error: "invalid_body" };
  const ctx = await context(input.replyId);
  if (!ctx) return { ok: false, error: "not_found" };
  // A value message (feature 020) is sent under the draft's own id: two members approving it send it once.
  let image: MessageImage | null = null;
  let pdf: MailAttachment | null = null;
  let unsubscribeText: string | null = null;
  if (input.value) {
    const [draft] = await db
      .select({ status: valueDraft.status, imageId: campaign.valueImageId, attachmentId: campaign.valueAttachmentId, unsubscribeText: campaign.unsubscribeText })
      .from(valueDraft)
      .innerJoin(campaign, eq(campaign.id, valueDraft.campaignId))
      .where(and(eq(valueDraft.id, input.id), eq(valueDraft.replyId, input.replyId)));
    if (!draft) return { ok: false, error: "not_found" };
    if (draft.status === "dismissed") return { ok: false, error: "value_dismissed" };
    if (input.value.keepImage && draft.imageId) image = await loadImage(draft.imageId);
    if (input.value.keepAttachment && draft.attachmentId) pdf = await loadAttachment(draft.attachmentId);
    unsubscribeText = draft.unsubscribeText ?? DEFAULT_UNSUBSCRIBE_TEXT.pl;
  }
  const { box } = ctx;
  const to = answerAddress(ctx.reply.fromEmail);
  if (!to) return { ok: false, error: "recipient_unclear" };
  // Pause and the daily limit hold back campaigns only; a mailbox that cannot log in cannot answer either.
  if (box.status !== "ok") return { ok: false, error: "mailbox_unavailable" };
  // A hard ceiling still protects the mailbox's reputation from a flood of hand-written mail.
  if ((await usedToday(box.id, new Date())) >= 2 * box.dailyLimit) return { ok: false, error: "daily_cap" };
  // A templated value message also respects an opt-out of the contact's own address.
  if ((await blockedAddresses(input.value ? [to, ctx.contactEmail] : [to])).size > 0) return { ok: false, error: "blocked" };
  // Everything that can fail before the SMTP call happens before the reservation.
  const credentials = await credentialsOf(box);
  const dkim = await dkimFor(box);
  // A value message is templated mail: it carries the campaign's unsubscribe footer and one-click headers.
  const links = unsubscribeText === null ? null : unsubscribeLinks(await unsubscribeLinkFor(ctx.reply.contactId, to));

  // Fallback keys of messages without a Message-ID are ours, not the contact's: they cannot thread.
  const theirs = ctx.reply.messageId.endsWith(`@imap.${box.id}>`) ? null : (messageIds(ctx.reply.messageId)[0] ?? null);
  const references = [ctx.first?.messageId, theirs].filter((v): v is string => Boolean(v));
  const subject = toSubjectLine(`Re: ${(ctx.reply.subject || ctx.first?.subject || "").replace(RE_PREFIX, "")}`).slice(0, 500);
  const footer = links && `${unsubscribeText?.trim()}\n${links.unsubscribeUrl}`;
  const content = mailBody([body, box.signature?.trim(), footer].filter((b): b is string => Boolean(b)), image);
  const message: ComposedMessage = {
    messageId: `<${randomUUID()}@${box.email.split("@")[1]}>`,
    subject,
    ...content,
    ...((content.attachments || pdf) && { attachments: [...(content.attachments ?? []), ...(pdf ? [pdf] : [])] }),
    headers: {
      ...(references.length > 0 && { "In-Reply-To": references.at(-1) as string, References: references.join(" ") }),
      ...(links && { "List-Unsubscribe": `<${links.oneClickUrl}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" }),
    },
    inReplyTo: references.at(-1) ?? null,
  };

  const row = {
    replyId: ctx.reply.id,
    contactId: ctx.reply.contactId,
    mailboxId: box.id,
    campaignId: ctx.reply.campaignId,
    sentById: input.memberId,
    messageId: message.messageId,
    inReplyTo: message.inReplyTo,
    toEmail: to,
    subject,
    // The conversation shows what went with the text.
    body: [body, image && `[${image.alt}]`, pdf && `[${pdf.filename}]`].filter(Boolean).join("\n\n"),
    status: "sending" as const,
    error: null,
    sentAt: new Date(),
  };
  const [reserved] = await db.insert(memberMessage).values({ id: input.id, ...row }).onConflictDoNothing().returning({ id: memberMessage.id });
  if (!reserved) {
    // The same draft again: retry only after a failure, by the same member for the same reply.
    const [retry] = await db
      .update(memberMessage)
      .set(row)
      .where(
        and(
          eq(memberMessage.id, input.id),
          eq(memberMessage.status, "failed"),
          // After an unclear outcome the message may have arrived: only a new, deliberate draft sends again.
          not(like(memberMessage.error, "uncertain%")),
          eq(memberMessage.sentById, input.memberId),
          eq(memberMessage.replyId, input.replyId),
        ),
      )
      .returning({ id: memberMessage.id });
    if (!retry) {
      const [existing] = await db
        .select({ status: memberMessage.status, error: memberMessage.error, replyId: memberMessage.replyId })
        .from(memberMessage)
        .where(eq(memberMessage.id, input.id));
      if (existing?.replyId !== input.replyId) return { ok: false, error: "not_found" };
      if (existing.status === "sent") return { ok: true };
      if (existing.status === "sending") return { ok: false, error: "in_progress" };
      return { ok: false, error: existing.error?.startsWith("uncertain") ? "send_uncertain" : "not_found" };
    }
  }
  // Approval and dismissal exclude each other: dismissing is refused once this reservation exists, and a
  // dismissal that came first stops the send here.
  if (input.value) {
    const [still] = await db.select({ status: valueDraft.status }).from(valueDraft).where(eq(valueDraft.id, input.id));
    if (still?.status === "dismissed") {
      await db.update(memberMessage).set({ status: "failed", error: "dismissed" }).where(eq(memberMessage.id, input.id));
      return { ok: false, error: "value_dismissed" };
    }
  }

  // Again: what was prepared above waited for other servers, and they may have opted out meanwhile.
  if ((await blockedAddresses(input.value ? [to, ctx.contactEmail] : [to])).size > 0) {
    await db.update(memberMessage).set({ status: "failed", error: "blocked" }).where(eq(memberMessage.id, input.id));
    return { ok: false, error: "blocked" };
  }
  let outcome: SendOutcome;
  try {
    outcome = await sender({
      smtp: { host: box.smtpHost, port: box.smtpPort },
      imap: { host: box.imapHost, port: box.imapPort },
      credentials,
      dkim,
      copyToSent: true,
      from: { name: toDisplayName(box.displayName), address: box.email },
      to: { name: "", address: to },
      message,
    });
  } catch {
    outcome = { ok: false, kind: "uncertain", code: "exception" };
  }
  if (!outcome.ok) {
    const uncertain = outcome.kind === "uncertain";
    await db
      .update(memberMessage)
      .set({ status: "failed", error: uncertain ? `uncertain_${outcome.code}` : outcome.code })
      .where(eq(memberMessage.id, input.id));
    return { ok: false, error: uncertain ? "send_uncertain" : `send_${outcome.kind}` };
  }
  await db.update(memberMessage).set({ status: "sent", sentAt: new Date() }).where(eq(memberMessage.id, input.id));
  if (input.value) await db.update(valueDraft).set({ status: "sent", decidedById: input.memberId, decidedAt: new Date() }).where(eq(valueDraft.id, input.id));
  await db.update(reply).set({ handled: true }).where(eq(reply.id, ctx.reply.id));
  await advanceLead(ctx.reply.contactId, "new", "in_progress", input.memberId);
  return { ok: true };
}

/** An AI draft of the answer; the member edits and sends it themselves. */
export async function draftMemberReply(replyId: string, options: AiOptions = {}): Promise<Result<{ body: string }>> {
  const ctx = await context(replyId);
  if (!ctx) return { ok: false, error: "not_found" };
  const [ours] = ctx.first?.variantId ? await db.select({ body: campaignVariant.body }).from(campaignVariant).where(eq(campaignVariant.id, ctx.first.variantId)) : [];
  const [prod] = ctx.reply.campaignId
    ? await db.select({ name: product.name, description: product.description }).from(campaign).innerJoin(product, eq(product.id, campaign.productId)).where(eq(campaign.id, ctx.reply.campaignId))
    : [];
  const result = await draftAnswerToReply(
    { replyText: textForAi(ctx.reply.body), ourText: ours?.body ?? "", category: ctx.reply.category as ReplyCategory | null, product: prod ?? null },
    options,
  );
  return result.ok ? { ok: true, body: result.value } : { ok: false, error: result.error };
}
