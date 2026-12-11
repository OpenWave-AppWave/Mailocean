import { randomUUID } from "node:crypto";
import { and, eq, like, not } from "drizzle-orm";
import { campaign, campaignVariant, contact, mailbox, memberMessage, product, reply, sentMessage } from "@/db/schema";
import { toStorable } from "@/lib/contact-import";
import { blockedAddresses } from "@/lib/contacts";
import { type ComposedMessage, toDisplayName } from "@/lib/compose-message";
import { db } from "@/lib/db";
import type { AiOptions } from "@/lib/openai";
import { draftAnswerToReply, type ReplyCategory } from "@/lib/reply-ai";
import { messageIds, textForAi } from "@/lib/reply-parse";
import { credentialsOf, dkimFor, type Sender, type SendOutcome, smtpSender, usedToday } from "@/lib/sending";
import type { Result } from "@/lib/team";
import { toSubjectLine } from "@/lib/template";

export const MAX_REPLY_BODY = 10_000;
const RE_PREFIX = /^(\s*(re|odp|aw|sv|wg|fwd?)\s*:\s*)+/i;

/** The reply being answered, the mailbox it arrived in, and the first campaign message of the thread. */
async function context(replyId: string) {
  const [row] = await db
    .select({ reply, box: mailbox, leadStatus: contact.leadStatus })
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

/**
 * Sends a member's answer from the mailbox that received the reply, to the address that wrote it, in the
 * same thread. `id` comes from the browser once per draft: the row is reserved before the SMTP call, so a
 * repeated request returns the first outcome instead of sending again; a failed attempt may be retried.
 */
export async function sendMemberReply(input: { id: string; replyId: string; body: string; memberId: string }, sender: Sender = smtpSender): Promise<Result> {
  const body = toStorable(input.body).trim();
  if (!body || body.length > MAX_REPLY_BODY) return { ok: false, error: "invalid_body" };
  const ctx = await context(input.replyId);
  if (!ctx) return { ok: false, error: "not_found" };
  const { box } = ctx;
  const to = ctx.reply.fromEmail;
  // Pause and the daily limit hold back campaigns only; a mailbox that cannot log in cannot answer either.
  if (box.status !== "ok") return { ok: false, error: "mailbox_unavailable" };
  // A hard ceiling still protects the mailbox's reputation from a flood of hand-written mail.
  if ((await usedToday(box.id, new Date())) >= 2 * box.dailyLimit) return { ok: false, error: "daily_cap" };
  if ((await blockedAddresses([to])).size > 0) return { ok: false, error: "blocked" };
  // Everything that can fail before the SMTP call happens before the reservation.
  const credentials = credentialsOf(box);
  const dkim = await dkimFor(box.domainId);

  // Fallback keys of messages without a Message-ID are ours, not the contact's: they cannot thread.
  const theirs = ctx.reply.messageId.endsWith(`@imap.${box.id}>`) ? null : (messageIds(ctx.reply.messageId)[0] ?? null);
  const references = [ctx.first?.messageId, theirs].filter((v): v is string => Boolean(v));
  const subject = toSubjectLine(`Re: ${(ctx.reply.subject || ctx.first?.subject || "").replace(RE_PREFIX, "")}`).slice(0, 500);
  const text = `${[body, box.signature?.trim()].filter(Boolean).join("\n\n")}\n`;
  const message: ComposedMessage = {
    messageId: `<${randomUUID()}@${box.email.split("@")[1]}>`,
    subject,
    text,
    headers: references.length ? { "In-Reply-To": references.at(-1) as string, References: references.join(" ") } : {},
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
    body,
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
    outcome = { ok: false, kind: "transient", code: "exception" };
  }
  if (!outcome.ok) {
    // Refusals (login, sender, recipient, content) delivered nothing; a timeout or dropped connection may have.
    const uncertain = outcome.kind === "transient";
    await db
      .update(memberMessage)
      .set({ status: "failed", error: uncertain ? `uncertain_${outcome.code}` : outcome.code })
      .where(eq(memberMessage.id, input.id));
    return { ok: false, error: uncertain ? "send_uncertain" : `send_${outcome.kind}` };
  }
  await db.update(memberMessage).set({ status: "sent", sentAt: new Date() }).where(eq(memberMessage.id, input.id));
  await db.update(reply).set({ handled: true }).where(eq(reply.id, ctx.reply.id));
  if (ctx.leadStatus === "new") await db.update(contact).set({ leadStatus: "in_progress" }).where(and(eq(contact.id, ctx.reply.contactId), eq(contact.leadStatus, "new")));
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
