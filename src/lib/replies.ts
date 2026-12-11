import { and, count, desc, eq, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import { type ParsedMail, simpleParser } from "mailparser";
import { toStorable } from "@/lib/contact-import";
import { toDisplayName } from "@/lib/compose-message";
import { campaign, campaignContact, campaignVariant, contact, mailbox, memberMessage, product, reply, sentMessage, suppression, user } from "@/db/schema";
import { db } from "@/lib/db";
import { fetchInbox, type InboxCursor, type InboxHandlers, type InboxFilter as MailFilter, mapConnectionError } from "@/lib/mail-connection";
import { classifyReply, type ReplyCategory } from "@/lib/reply-ai";
import { bounceStatus, isAutoReply, isBounceSender, isFreeMailDomain, messageIds, textForAi } from "@/lib/reply-parse";
import { decryptSecret } from "@/lib/secrets";
import type { Result } from "@/lib/team";

type MailboxRow = typeof mailbox.$inferSelect;
export type Fetcher = (box: MailboxRow, cursor: InboxCursor, filter: MailFilter, handlers: InboxHandlers) => Promise<void>;
export type Classifier = typeof classifyReply;

const MAX_BODY = 20_000;
/** Reply categories that make the contact a lead (and count as positive in statistics). */
export const LEAD_CATEGORIES: ReplyCategory[] = ["interested", "meeting", "question"];
const CLASSIFY_PER_RUN = 20;
const MAX_CLASSIFY_ATTEMPTS = 5;

export const imapFetcher: Fetcher = (box, cursor, filter, handlers) =>
  fetchInbox(
    { host: box.imapHost, port: box.imapPort },
    { username: box.username, password: decryptSecret(box.password, `mailbox:${box.id}:password`) },
    cursor,
    filter,
    handlers,
  );

const errorCode = (error: unknown): string => {
  const e = error as { code?: unknown; cause?: unknown } | null;
  if (typeof e?.code === "string") return e.code;
  return e?.cause ? errorCode(e.cause) : "";
};
// SQLSTATE 08 (connection), 53 (resources), 57 (shutdown) and socket errors: the database, not the message.
const databaseUnavailable = (error: unknown) => /^(08|53|57)|^E(CONNREFUSED|CONNRESET|PIPE|TIMEDOUT)$|^ENOTFOUND$/.test(errorCode(error));

// Real replies may carry attachments: the text is near the top, so a cut message still parses.
const CONTACT_LIMIT = 2 * 1024 * 1024;
// Bounce reports and messages that only quote our Message-ID can come from anyone: keep them small.
const OTHER_LIMIT = 256 * 1024;

/** Polls every working mailbox that has sent campaign mail, then classifies what is waiting. */
export async function pollAllMailboxes(fetcher: Fetcher = imapFetcher, classifier: Classifier = classifyReply, signal?: AbortSignal) {
  const boxes = await db
    .select({ id: mailbox.id })
    .from(mailbox)
    .where(and(eq(mailbox.status, "ok"), sql`exists (select 1 from ${sentMessage} s where s.mailbox_id = "mailbox"."id")`));
  const summary = { mailboxes: 0, stored: 0, failed: 0 };
  let next = 0;
  const lane = async () => {
    while (next < boxes.length && !signal?.aborted) {
      const { id } = boxes[next++];
      try {
        summary.stored += await pollMailbox(id, fetcher);
        summary.mailboxes++;
      } catch (error) {
        summary.failed++;
        // A fixed connection code, never the error text: IMAP errors can echo server responses.
        console.error(`reply-poll: mailbox ${id} failed (${mapConnectionError(error)})`);
      }
    }
  };
  await Promise.all(Array.from({ length: 3 }, lane));
  const classified = await classifyPending(classifier);
  return { ...summary, classified };
}

/** Reads new INBOX mail of one mailbox and stores what belongs to a campaign contact. Returns how many were stored. */
export async function pollMailbox(boxId: string, fetcher: Fetcher = imapFetcher) {
  const [box] = await db.select().from(mailbox).where(eq(mailbox.id, boxId));
  if (!box) return 0;
  const [first] = await db.select({ at: sql<Date>`min(${sentMessage.sentAt})` }).from(sentMessage).where(eq(sentMessage.mailboxId, boxId));
  const since = first?.at ? new Date(first.at) : new Date();
  // Addresses this mailbox wrote to and its own Message-ID domain decide what is worth downloading.
  const recipients = new Set(
    (
      await db
        .select({ email: contact.email })
        .from(campaignContact)
        .innerJoin(contact, eq(contact.id, campaignContact.contactId))
        .where(eq(campaignContact.mailboxId, boxId))
    ).map((r) => r.email),
  );
  const ownIds = `@${box.email.split("@")[1]}>`;
  // Mail between our own mailboxes is warm-up (feature 009), never a reply.
  const ours = new Set((await db.select({ email: mailbox.email }).from(mailbox)).map((m) => m.email));
  const filter: MailFilter = (h) =>
    ours.has(h.from) ? 0 : recipients.has(h.from) ? CONTACT_LIMIT : isBounceSender(h.from) || h.messageIds.some((id) => id.endsWith(ownIds)) ? OTHER_LIMIT : 0;

  let stored = 0;
  try {
    await fetcher(
      box,
      { uidValidity: box.imapUidValidity, lastUid: box.imapLastUid, since },
      filter,
      {
        message: async (m) => {
          let parsed: ParsedMail;
          try {
            parsed = await simpleParser(m.source, { skipHtmlToText: false, skipTextToHtml: true, skipImageLinks: true });
          } catch {
            // An unparsable message is skipped; database errors below stop the poll so the message is retried.
            console.error(`reply-poll: message ${m.uid} of mailbox ${boxId} could not be parsed`);
            return;
          }
          try {
            if (await storeMessage(box, m.uid, m.uidValidity, m.source, parsed, m.receivedAt)) stored++;
          } catch (error) {
            // A lost database stops the poll before the cursor moves, so the message is retried. Anything else
            // comes from the message itself and would fail forever: skip it.
            if (databaseUnavailable(error)) throw error;
            console.error(`reply-poll: message ${m.uid} of mailbox ${boxId} skipped (${errorCode(error) || "error"})`);
          }
        },
        progress: async (uidValidity, lastUid) => {
          await db.update(mailbox).set({ imapUidValidity: uidValidity, imapLastUid: lastUid, repliesCheckedAt: new Date() }).where(eq(mailbox.id, boxId));
        },
      },
    );
  } catch (error) {
    if (mapConnectionError(error) === "wrong_password") {
      await db.update(mailbox).set({ status: "auth_failed", statusDetail: "imap_wrong_password", checkedAt: new Date() }).where(eq(mailbox.id, boxId));
    }
    throw error;
  }
  return stored;
}

/** Parses one message, matches it to a campaign send or contact, stores it and applies its effects. */
async function storeMessage(box: MailboxRow, uid: number, uidValidity: string, source: Buffer, parsed: ParsedMail, internalDate: Date | null) {
  const from = parsed.from?.value[0];
  const fromEmail = toStorable(from?.address ?? "").toLowerCase().slice(0, 320);
  const fromName = toDisplayName(toStorable(from?.name ?? "")) || null;
  const subject = toStorable(parsed.subject ?? "").slice(0, 500);
  const raw = source.toString("utf8");
  // The server's arrival time; a sender's Date header could pin a message to the top.
  const receivedAt = internalDate ?? new Date();
  const key = toStorable(parsed.messageId ?? "").slice(0, 500) || `<${uid}.${uidValidity}@imap.${box.id}>`;
  const contentType = parsed.headers.get("content-type") as { value?: string } | string | undefined;
  const isReport = /multipart\/report/i.test(typeof contentType === "string" ? contentType : (contentType?.value ?? ""));

  if (isBounceSender(fromEmail) || isReport) {
    const sent = await sentFor(messageIds(raw), box.id);
    if (!sent) return false;
    const status = bounceStatus(raw);
    const insert = await db
      .insert(reply)
      .values({
        mailboxId: box.id,
        contactId: sent.contactId,
        campaignId: sent.campaignId,
        campaignContactId: sent.campaignContactId,
        sentMessageId: sent.id,
        messageId: key,
        fromEmail,
        subject,
        body: `Delivery status: ${status}`,
        kind: "bounce",
        handled: true,
        receivedAt,
      })
      .onConflictDoNothing()
      .returning({ id: reply.id });
    if (insert.length && status === "permanent") {
      await db.update(contact).set({ emailStatus: "invalid", updatedAt: new Date() }).where(eq(contact.id, sent.contactId));
      await db.update(campaignContact).set({ status: "stopped", stopReason: "bounced" }).where(and(eq(campaignContact.contactId, sent.contactId), eq(campaignContact.status, "active")));
    }
    return insert.length > 0;
  }

  const ids = [parsed.inReplyTo ?? "", ...[parsed.references ?? []].flat()].flatMap((v) => messageIds(v));
  const sent = await sentFor(ids, box.id);
  const answered = sent ? null : await memberThreadFor(ids, box.id);
  // Not in a thread we started: accept it from a contact this mailbox wrote to (newest enrolment).
  const enrolment = sent
    ? { contactId: sent.contactId, campaignId: sent.campaignId, campaignContactId: sent.campaignContactId, sentMessageId: sent.id as string | null }
    : (answered ?? (await enrolmentFor(fromEmail, box.id)));
  if (!enrolment) return false;

  const text = toStorable(parsed.text ?? "");
  // A thread we started proves itself (our Message-IDs are random); a From address alone can be forged.
  const verified = Boolean(sent || answered);
  const auto = isAutoReply(
    {
      autoSubmitted: String(parsed.headers.get("auto-submitted") ?? "") || undefined,
      autoReply: parsed.headers.has("x-autoreply") || parsed.headers.has("x-autorespond"),
      precedence: String(parsed.headers.get("precedence") ?? "") || undefined,
    },
    subject,
  );
  const insert = await db
    .insert(reply)
    .values({
      mailboxId: box.id,
      ...enrolment,
      messageId: key,
      fromEmail,
      fromName,
      subject,
      body: text.slice(0, MAX_BODY),
      kind: auto ? "auto_reply" : "reply",
      handled: auto,
      verified,
      receivedAt,
    })
    .onConflictDoNothing()
    .returning({ id: reply.id });
  if (insert.length === 0) return false;
  if (!auto) await stopForReply(enrolment.campaignId, enrolment.contactId, verified);
  return true;
}

async function sentFor(ids: string[], mailboxId: string) {
  if (ids.length === 0) return null;
  const [row] = await db
    .select()
    .from(sentMessage)
    .where(and(inArray(sentMessage.messageId, ids), eq(sentMessage.mailboxId, mailboxId)))
    .orderBy(desc(sentMessage.sentAt))
    .limit(1);
  return row ?? null;
}

/** A hand-written answer (feature 008) the message refers to: the thread continues the answered reply's. */
async function memberThreadFor(ids: string[], mailboxId: string) {
  if (ids.length === 0) return null;
  const [row] = await db
    .select({ contactId: reply.contactId, campaignId: reply.campaignId, campaignContactId: reply.campaignContactId, sentMessageId: reply.sentMessageId })
    .from(memberMessage)
    .innerJoin(reply, eq(reply.id, memberMessage.replyId))
    .where(and(inArray(memberMessage.messageId, ids), eq(memberMessage.mailboxId, mailboxId), eq(memberMessage.status, "sent")))
    .orderBy(desc(memberMessage.sentAt))
    .limit(1);
  return row ?? null;
}

async function enrolmentFor(email: string, mailboxId: string) {
  if (!email) return null;
  const [row] = await db
    .select({ contactId: campaignContact.contactId, campaignId: campaignContact.campaignId, campaignContactId: campaignContact.id })
    .from(campaignContact)
    .innerJoin(contact, eq(contact.id, campaignContact.contactId))
    .where(and(eq(contact.email, email), eq(campaignContact.mailboxId, mailboxId)))
    .orderBy(desc(campaignContact.enrolledAt))
    .limit(1);
  return row ? { ...row, sentMessageId: null } : null;
}

/** A real reply stops the contact everywhere, and with the campaign option the rest of their company too. */
async function stopForReply(campaignId: string | null, contactId: string, verified: boolean) {
  await db
    .update(campaignContact)
    .set({ status: "stopped", stopReason: "replied" })
    .where(and(eq(campaignContact.contactId, contactId), eq(campaignContact.status, "active")));
  if (!campaignId) return;
  const [c] = await db.select({ stop: campaign.stopOnCompanyReply }).from(campaign).where(eq(campaign.id, campaignId));
  const [person] = await db.select({ email: contact.email }).from(contact).where(eq(contact.id, contactId));
  const domain = person?.email.split("@")[1] ?? "";
  // A spoofable sender must not be able to stop a whole company.
  if (!verified || !c?.stop || !domain || isFreeMailDomain(domain)) return;
  await db.execute(
    sql`update ${campaignContact} set status = 'stopped', stop_reason = 'replied' where campaign_id = ${campaignId} and status = 'active' and contact_id in (select id from ${contact} where split_part(email, '@', 2) = ${domain})`,
  );
}

// ---- Classification

/** Classifies waiting replies (a few per run); failures are retried at the next runs, up to five times. */
export async function classifyPending(classifier: Classifier = classifyReply) {
  const pending = await db
    .select()
    .from(reply)
    .where(and(eq(reply.kind, "reply"), isNull(reply.category), lt(reply.classifyAttempts, MAX_CLASSIFY_ATTEMPTS)))
    .orderBy(reply.receivedAt)
    .limit(CLASSIFY_PER_RUN);
  let done = 0;
  for (const r of pending) {
    // Our side as the step's template, not the sent text: no names, signature or unsubscribe link.
    const [ours] = r.sentMessageId
      ? await db.select({ body: campaignVariant.body }).from(sentMessage).innerJoin(campaignVariant, eq(campaignVariant.id, sentMessage.variantId)).where(eq(sentMessage.id, r.sentMessageId))
      : [];
    const [prod] = r.campaignId
      ? await db.select({ name: product.name, description: product.description }).from(campaign).innerJoin(product, eq(product.id, campaign.productId)).where(eq(campaign.id, r.campaignId))
      : [];
    const result = await classifier({ replyText: textForAi(r.body), ourText: ours?.body ?? "", product: prod ?? null });
    if (!result.ok) {
      await db.update(reply).set({ classifyAttempts: sql`${reply.classifyAttempts} + 1` }).where(eq(reply.id, r.id));
      if (result.error === "ai_not_configured") break;
      continue;
    }
    // A member may have set a category meanwhile: theirs wins.
    const [updated] = await db
      .update(reply)
      .set({ category: result.value.category, summary: result.value.summary, categorySetBy: "ai", classifiedAt: new Date() })
      .where(and(eq(reply.id, r.id), isNull(reply.category)))
      .returning({ id: reply.id });
    if (updated) {
      await applyCategory(r, result.value.category);
      done++;
    }
  }
  return done;
}

/**
 * Unsubscribe → blocklist (only for authenticated senders; the entry remembers the reply, so changing the
 * category lifts it); interested, meeting, question → lead "new" (an existing lead keeps its status).
 */
async function applyCategory(r: { id: string; contactId: string; fromEmail: string; verified: boolean }, category: ReplyCategory) {
  if (category === "unsubscribe" && r.verified) {
    const [person] = await db.select({ email: contact.email }).from(contact).where(eq(contact.id, r.contactId));
    const values = [...new Set([person?.email, r.fromEmail].filter((e): e is string => Boolean(e)))].map((value) => ({ kind: "email" as const, value, replyId: r.id }));
    if (values.length) await db.insert(suppression).values(values).onConflictDoNothing();
  } else {
    await db.delete(suppression).where(eq(suppression.replyId, r.id));
    // Another verified or member-set unsubscribe from the same contact keeps them blocked.
    const [other] = await db
      .select({ id: reply.id, fromEmail: reply.fromEmail })
      .from(reply)
      .where(and(eq(reply.contactId, r.contactId), eq(reply.category, "unsubscribe"), ne(reply.id, r.id), or(eq(reply.verified, true), eq(reply.categorySetBy, "member"))))
      .limit(1);
    if (other) await applyCategory({ ...other, contactId: r.contactId, verified: true }, "unsubscribe");
  }
  if (LEAD_CATEGORIES.includes(category)) {
    await db.update(contact).set({ leadStatus: "new", leadAt: new Date() }).where(and(eq(contact.id, r.contactId), isNull(contact.leadStatus)));
  }
}

/** A member's category; a member's unsubscribe blocks even an unverified sender (they read the message). */
export async function setReplyCategory(id: string, category: ReplyCategory): Promise<Result> {
  const [row] = await db
    .update(reply)
    .set({ category, categorySetBy: "member", classifiedAt: new Date() })
    .where(and(eq(reply.id, id), eq(reply.kind, "reply")))
    .returning({ id: reply.id, contactId: reply.contactId, fromEmail: reply.fromEmail });
  if (!row) return { ok: false, error: "not_found" };
  await applyCategory({ ...row, verified: true }, category);
  return { ok: true };
}

export async function setReplyHandled(id: string, handled: boolean): Promise<Result> {
  const [row] = await db.update(reply).set({ handled }).where(eq(reply.id, id)).returning({ id: reply.id });
  return row ? { ok: true } : { ok: false, error: "not_found" };
}

export async function setLeadStatus(contactId: string, status: (typeof contact.$inferSelect)["leadStatus"]): Promise<Result> {
  const [row] = await db
    .update(contact)
    .set({ leadStatus: status, leadAt: status ? sql`coalesce(${contact.leadAt}, now())` : null, updatedAt: new Date() })
    .where(eq(contact.id, contactId))
    .returning({ id: contact.id });
  return row ? { ok: true } : { ok: false, error: "not_found" };
}

// ---- Queries

export type InboxFilter = { category?: ReplyCategory | "unclassified"; campaignId?: string; kind?: "reply" | "auto_reply" | "bounce"; showHandled?: boolean };

export function listReplies(filter: InboxFilter) {
  const conditions = [eq(reply.kind, filter.kind ?? "reply")];
  if (!filter.showHandled) conditions.push(eq(reply.handled, false));
  if (filter.category === "unclassified") conditions.push(isNull(reply.category));
  else if (filter.category) conditions.push(eq(reply.category, filter.category));
  if (filter.campaignId) conditions.push(eq(reply.campaignId, filter.campaignId));
  return db
    .select({
      id: reply.id,
      fromEmail: reply.fromEmail,
      fromName: reply.fromName,
      subject: reply.subject,
      category: reply.category,
      summary: reply.summary,
      handled: reply.handled,
      verified: reply.verified,
      receivedAt: reply.receivedAt,
      contactId: reply.contactId,
      company: contact.company,
      campaign: campaign.name,
    })
    .from(reply)
    .innerJoin(contact, eq(contact.id, reply.contactId))
    .leftJoin(campaign, eq(campaign.id, reply.campaignId))
    .where(and(...conditions))
    .orderBy(desc(reply.receivedAt))
    .limit(200);
}

export async function unhandledCount() {
  const [{ total }] = await db.select({ total: count() }).from(reply).where(and(eq(reply.kind, "reply"), eq(reply.handled, false)));
  return total;
}

/** One reply with the conversation it belongs to: our messages and their replies in that campaign, oldest first. */
export async function getConversation(id: string) {
  const [r] = await db
    .select({
      reply,
      contact: { id: contact.id, email: contact.email, firstName: contact.firstName, lastName: contact.lastName, company: contact.company, leadStatus: contact.leadStatus },
      campaign: { id: campaign.id, name: campaign.name },
      mailbox: mailbox.email,
    })
    .from(reply)
    .innerJoin(contact, eq(contact.id, reply.contactId))
    .leftJoin(campaign, eq(campaign.id, reply.campaignId))
    .leftJoin(mailbox, eq(mailbox.id, reply.mailboxId))
    .where(eq(reply.id, id));
  if (!r) return null;
  const sameCampaign = r.reply.campaignId ? eq(sentMessage.campaignId, r.reply.campaignId) : sql`false`;
  const sameThread = r.reply.campaignId ? eq(memberMessage.campaignId, r.reply.campaignId) : eq(memberMessage.replyId, id);
  const [ours, handWritten, theirs] = await Promise.all([
    db
      .select({ id: sentMessage.id, subject: sentMessage.subject, body: sentMessage.body, at: sentMessage.sentAt })
      .from(sentMessage)
      .where(and(eq(sentMessage.contactId, r.contact.id), sameCampaign, eq(sentMessage.status, "sent"))),
    db
      .select({ id: memberMessage.id, subject: memberMessage.subject, body: memberMessage.body, at: memberMessage.sentAt, sentBy: user.name })
      .from(memberMessage)
      .leftJoin(user, eq(user.id, memberMessage.sentById))
      .where(and(eq(memberMessage.contactId, r.contact.id), sameThread, eq(memberMessage.status, "sent"))),
    db
      .select({ id: reply.id, subject: reply.subject, body: reply.body, at: reply.receivedAt, kind: reply.kind, fromEmail: reply.fromEmail, verified: reply.verified })
      .from(reply)
      .where(and(eq(reply.contactId, r.contact.id), r.reply.campaignId ? eq(reply.campaignId, r.reply.campaignId) : eq(reply.id, id))),
  ]);
  const thread = [
    ...ours.map((m) => ({ ...m, from: "us" as const, fromEmail: null, verified: true, sentBy: null as string | null })),
    ...handWritten.map((m) => ({ ...m, from: "us" as const, fromEmail: null, verified: true, sentBy: m.sentBy ?? "—" })),
    ...theirs.map((m) => ({ ...m, from: "them" as const, sentBy: null as string | null })),
  ].sort((a, b) => a.at.getTime() - b.at.getTime());
  return { ...r, thread };
}

export function listLeads(status?: (typeof contact.$inferSelect)["leadStatus"]) {
  const lastReply = sql<string | null>`(select r.category from ${reply} r where r.contact_id = "contact"."id" and r.kind = 'reply' order by r.received_at desc limit 1)`;
  const lastCampaign = sql<string | null>`(select c.name from ${reply} r join ${campaign} c on c.id = r.campaign_id where r.contact_id = "contact"."id" order by r.received_at desc limit 1)`;
  return db
    .select({
      id: contact.id,
      email: contact.email,
      firstName: contact.firstName,
      lastName: contact.lastName,
      company: contact.company,
      leadStatus: contact.leadStatus,
      leadAt: contact.leadAt,
      lastCategory: lastReply,
      campaign: lastCampaign,
    })
    .from(contact)
    .where(status ? eq(contact.leadStatus, status) : sql`${contact.leadStatus} is not null`)
    .orderBy(desc(contact.leadAt))
    .limit(500);
}

export function contactReplies(contactId: string) {
  return db
    .select({ id: reply.id, subject: reply.subject, kind: reply.kind, category: reply.category, summary: reply.summary, receivedAt: reply.receivedAt })
    .from(reply)
    .where(eq(reply.contactId, contactId))
    .orderBy(desc(reply.receivedAt));
}
