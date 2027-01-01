import { and, count, desc, eq, gt, inArray, isNotNull, isNull, like, lt, lte, ne, or, sql } from "drizzle-orm";
import type { ParsedMail } from "mailparser";
import { toStorable } from "@/lib/contact-import";
import { advanceLead } from "@/lib/crm";
import { toDisplayName } from "@/lib/compose-message";
import { campaign, campaignContact, campaignVariant, contact, goneMessage, mailbox, mailboxSkipped, memberMessage, product, reply, type REPLY_KINDS, sentMessage, suppression, user } from "@/db/schema";
import { connectionLost, databaseUnavailable, db, type Executor, type Tx, errorCode } from "@/lib/db";
import { addressHashes, keepAway } from "@/lib/erased-address";
import { credentialsOf } from "@/lib/mailbox-credentials";
import { JUNK_GONE, mailboxState } from "@/lib/mailbox-state";
import { confirmedSince, decline } from "@/lib/mailing/subscriptions";
import { fetchInbox, type InboxCursor, type InboxHandlers, type InboxFilter as MailFilter, mapConnectionError } from "@/lib/mail-connection";
import { readsReplies } from "@/lib/mailboxes";
import { asksToStop, refusesInside } from "@/lib/opt-out";
import { classifyReply, type ReplyCategory } from "@/lib/reply-ai";
import { parseMail, senderOf } from "@/lib/mail-parse";
import { bounceStatus, isAutoReply, isBounceSender, isFreeMailDomain, messageIds, returnDate, textForAi } from "@/lib/reply-parse";
import { isReportMailbox, isReportSubject, parseAggregate, storeReport, unpackReport } from "@/lib/dmarc";
import { firstSends, guardAfterBounce } from "@/lib/send-guard";
import { startOfDay } from "@/lib/time";
import { contactTimeZone } from "@/lib/time-zones";
import type { Result } from "@/lib/team";
import { offerValue, VALUE_CATEGORIES, type ValueOpener, valuePendingSql, withdrawValue } from "@/lib/value-message";

type MailboxRow = typeof mailbox.$inferSelect;
export type Fetcher = (box: MailboxRow, cursor: InboxCursor, filter: MailFilter, handlers: InboxHandlers) => Promise<boolean | null | void>;
export type Classifier = typeof classifyReply;

const MAX_BODY = 20_000;
/** Reply categories that make the contact a lead (and count as positive in statistics). */
export const LEAD_CATEGORIES: ReplyCategory[] = ["interested", "meeting", "question"];
const CLASSIFY_PER_RUN = 20;
const MAX_CLASSIFY_ATTEMPTS = 5;
/** A recipient can forge reports citing our Message-IDs: only reports this soon after the send count as hard. */
const BOUNCE_WINDOW_MS = 48 * 3_600_000;
/** Replies a contact may send per 24 h before further ones are filed as handled and never sent to the AI. */
const FLOOD_LIMIT = 5;

export const imapFetcher: Fetcher = async (box, cursor, filter, handlers) => fetchInbox({ host: box.imapHost, port: box.imapPort }, await credentialsOf(box), cursor, filter, handlers);

/** The spam folder, over a connection of its own: trouble there says nothing about the inbox. */
const junkFetcher: Fetcher = async (box, cursor, filter, handlers) => fetchInbox({ host: box.imapHost, port: box.imapPort }, await credentialsOf(box), cursor, filter, handlers, undefined, "junk");
/** The servers empty it about as often. */
const JUNK_DAYS = 30;

// Real replies may carry attachments: the text is near the top, so a cut message still parses.
const CONTACT_LIMIT = 2 * 1024 * 1024;
// Bounce reports and messages that only quote our Message-ID can come from anyone: keep them small.
const OTHER_LIMIT = 256 * 1024;
// DMARC aggregate reports are compressed XML attachments, a few kilobytes to a few megabytes.
const REPORT_LIMIT = 5 * 1024 * 1024;

/** `strayBounces`: bounce reports that quote no message of ours, so nobody knows whose address they mean. */
type Tally = { due: number; read: number; failed: number; leftOut: number; strayBounces: number };

/** Polls every working mailbox that has sent campaign mail or receives DMARC reports, then classifies what is waiting. */
export async function pollAllMailboxes(fetcher: Fetcher = imapFetcher, classifier: Classifier = classifyReply, signal?: AbortSignal) {
  const all = await db.select({ id: mailbox.id, provider: mailbox.provider, status: mailbox.status, reads: readsReplies }).from(mailbox);
  const working = all.filter((box) => box.status === "ok");
  const boxes = working.filter((box) => box.reads);
  const providers: Partial<Record<MailboxRow["provider"], Tally>> = {};
  for (const { provider } of boxes) (providers[provider] ??= { due: 0, read: 0, failed: 0, leftOut: 0, strayBounces: 0 }).due++;
  let stored = 0;
  let next = 0;
  const lane = async () => {
    while (next < boxes.length && !signal?.aborted) {
      const { id, provider } = boxes[next++];
      const tally = providers[provider] as Tally;
      try {
        // Added after the wait: `stored += await …` would forget what other mailboxes found meanwhile.
        const found = await pollMailbox(id, fetcher, (what) => void tally[what]++);
        stored += found;
        tally.read++;
      } catch (error) {
        tally.failed++;
        // A fixed connection code, never the error text: IMAP errors can echo server responses.
        console.error(`reply-poll: mailbox ${id} failed (${mapConnectionError(error)})`);
      }
    }
  };
  await Promise.all(Array.from({ length: 3 }, lane));
  const classified = await classifyPending(classifier);
  return { mailboxes: all.length, working: working.length, providers, stored, classified };
}

/** One line for the log, without addresses. It names the reason when there was nothing to read: silence would look like a failure. */
export function pollLine({ mailboxes, working, providers, stored, classified }: Awaited<ReturnType<typeof pollAllMailboxes>>) {
  const reason = !mailboxes ? "no mailboxes" : !working ? `none of ${mailboxes} has status ok` : `none of ${working} working ones has sent mail or takes reports`;
  const read = Object.entries(providers).map(([provider, t]) => `${provider} due ${t.due}, read ${t.read}, failed ${t.failed}, left out ${t.leftOut}, bounces without our message ${t.strayBounces}`);
  return `${read.join("; ") || `nothing to read, ${reason}`}; stored ${stored}, classified ${classified}`;
}

/**
 * Reads new INBOX mail of one mailbox, then its spam folder, and stores what belongs to a campaign contact. Returns how many
 * were stored. `junk`: who reads spam; nobody, when a test reads the inbox its own way.
 */
export async function pollMailbox(boxId: string, fetcher: Fetcher = imapFetcher, counted: (what: "leftOut" | "strayBounces") => void = () => {}, junk: Fetcher | null = fetcher === imapFetcher ? junkFetcher : null) {
  const [box] = await db.select().from(mailbox).where(eq(mailbox.id, boxId));
  if (!box) return 0;
  // A member may connect it to another server while this runs: then nothing learned from the old one counts.
  const sameServer = and(eq(mailbox.id, boxId), eq(mailbox.imapHost, box.imapHost), eq(mailbox.imapPort, box.imapPort), eq(mailbox.username, box.username));
  const first = (await firstSends(boxId)).get(boxId);
  const reports = await isReportMailbox(box.email);
  // A report mailbox that never sent starts with the last week's reports.
  const since = first ?? new Date(Date.now() - (reports ? 7 * 86_400_000 : 0));
  // Addresses this mailbox wrote to (also when the campaign went on from another one) and its own Message-ID domain decide what is worth downloading.
  const recipients = new Set(
    (
      await db
        .selectDistinct({ email: contact.email, wroteTo: sentMessage.toEmail })
        .from(sentMessage)
        .innerJoin(contact, eq(contact.id, sentMessage.contactId))
        .where(eq(sentMessage.mailboxId, boxId))
    ).flatMap((r) => [r.email, r.wroteTo ?? r.email]),
  );
  const ownIds = `@${box.email.split("@")[1]}>`;
  // Mail between our own mailboxes is warm-up (feature 009), never a reply.
  const ours = new Set((await db.select({ email: mailbox.email }).from(mailbox)).map((m) => m.email));
  // Of the message being read now: whom we wrote to among its senders, and the messages it answers.
  let wrote: string[] = [];
  let answers: string[] = [];
  /** In spam only answers to our messages, and mail from those we wrote to. Reports there are too easy to forge. */
  const junkFilter: MailFilter = (h) =>
    ours.has(h.from) || isBounceSender(h.from)
      ? 0
      : (wrote = [h.from, ...(h.among ?? [])].filter((address) => recipients.has(address))).length
        ? CONTACT_LIMIT
        : (answers = h.messageIds.filter((id) => id.endsWith(ownIds))).length
          ? OTHER_LIMIT
          : 0;
  const filter: MailFilter = (h) =>
    ours.has(h.from)
      ? 0
      : reports && isReportSubject(h.subject)
        ? REPORT_LIMIT
        : (wrote = [h.from, ...(h.among ?? [])].filter((address) => recipients.has(address))).length
          ? CONTACT_LIMIT
          : isBounceSender(h.from) || (answers = h.messageIds.filter((id) => id.endsWith(ownIds))).length
            ? OTHER_LIMIT
            : 0;

  /** Shown at the mailbox, where a member can look for it in their mail program. */
  const leftOut = async (uidValidity: string, uid: number, reason: string) => {
    counted("leftOut");
    console.error(`reply-poll: message ${uid} of mailbox ${boxId} left out (${reason})`);
    await db.insert(mailboxSkipped).values({ mailboxId: boxId, uidValidity, uid, reason }).onConflictDoNothing();
    // What they wrote nobody knows, so it may be a "no": as after any answer, nothing more is sent to them.
    const theirs = wrote.length ? await enrolmentFor(wrote, boxId, new Date()) : await sentFor(answers, boxId);
    if (theirs) await db.transaction((tx) => stopForReply(tx, null, theirs.contactId, false));
  };
  let stored = 0;
  const began = new Date();
  const handlers = (inJunk: boolean): InboxHandlers => ({
    message: async (m) => {
      const skip = (reason: string) => leftOut(inJunk ? `junk:${m.uidValidity}` : m.uidValidity, m.uid, reason);
      let parsed: ParsedMail;
      try {
        parsed = await parseMail(m.source);
      } catch {
        // An unparsable message is left out; database errors below stop the poll so the message is retried.
        await skip("unparsable");
        return;
      }
      try {
        if (!inJunk && reports && isReportSubject(parsed.subject ?? "")) {
          for (const file of parsed.attachments.slice(0, 5)) {
            const report = parseAggregate(unpackReport(file.content) ?? "");
            if (report && (await storeReport(report, box.email, m.receivedAt ?? new Date()))) stored++;
          }
        } else if (await storeMessage(box, m.uid, m.uidValidity, m.source, parsed, m.receivedAt, () => counted("strayBounces"), inJunk)) stored++;
      } catch (error) {
        // A lost database stops the poll before the cursor moves, so the message is retried. Anything else
        // comes from the message itself and would fail forever: skip it.
        if (databaseUnavailable(error)) throw error;
        await skip(`not_stored ${errorCode(error)}`.trim());
      }
    },
    skipped: (uidValidity, uid, reason) => leftOut(inJunk ? `junk:${uidValidity}` : uidValidity, uid, reason),
    progress: async (uidValidity, lastUid) => {
      wrote = answers = [];
      const cursor = inJunk ? { junkUidValidity: uidValidity, junkLastUid: lastUid } : { imapUidValidity: uidValidity, imapLastUid: lastUid, repliesCheckedAt: new Date(), repliesFailures: 0 };
      const [same] = await db.update(mailbox).set(cursor).where(sameServer).returning({ id: mailbox.id });
      if (!same) throw new Error("the mailbox was connected to another server");
    },
  });
  /** False: an answer may be there that nobody has read. */
  async function readJunk(read: Fetcher) {
    const from = new Date(Math.max(since.getTime(), Date.now() - JUNK_DAYS * 86_400_000));
    try {
      const all = await read(box, { uidValidity: box.junkUidValidity, lastUid: box.junkLastUid, since: from }, junkFilter, handlers(true));
      await db.update(mailbox).set({ junkFailedSince: null, ...(all === null && box.junkUidValidity && { junkUidValidity: JUNK_GONE, junkLastUid: null }) }).where(sameServer);
      return all !== false;
    } catch (error) {
      if (lostDatabase(error)) throw error;
      // Only the first time: a server that never lets us in would fill the log.
      if (!box.junkFailedSince) console.error(`reply-poll: spam folder of mailbox ${boxId} failed (${mapConnectionError(error)})`);
      await db.update(mailbox).set({ junkFailedSince: sql`coalesce(${mailbox.junkFailedSince}, ${sql.param(new Date(), mailbox.junkFailedSince)}::timestamp)` }).where(sameServer);
      // One that never let us in must not hold up the reminders for good: the mailbox's page says to look there.
      const [now] = await db.select({ opened: isNotNull(mailbox.junkUidValidity) }).from(mailbox).where(eq(mailbox.id, boxId));
      return !now?.opened;
    }
  }
  try {
    // Half of it says nothing about the rest: a "no" may be in there.
    const all = (await fetcher(box, { uidValidity: box.imapUidValidity, lastUid: box.imapLastUid, since }, filter, handlers(false))) !== false && (!junk || !first || (await readJunk(junk)));
    await db.update(mailbox).set({ repliesReadAt: all ? sql`greatest(${mailbox.repliesReadAt}, ${sql.param(began, mailbox.repliesReadAt)}::timestamp)` : null }).where(sameServer);
  } catch (error) {
    if (lostDatabase(error)) throw error;
    await db.update(mailbox).set({ repliesFailures: sql`${mailbox.repliesFailures} + 1`, repliesReadAt: null }).where(sameServer);
    const code = mapConnectionError(error);
    if (code === "wrong_password" || code === "oauth_expired") {
      await db.update(mailbox).set(mailboxState("auth_failed", `imap_${code}`)).where(sameServer);
    }
    throw error;
  }
  return stored;
}

/** Only the codes of Postgres: a refused or lost connection to the mail server has the same names as one to the database. */
const lostDatabase = (error: unknown) => /^(08(?!P01)|53|57|40P01|40001)/.test(errorCode(error)) || connectionLost(error);

const SKIPPED_DAYS = 30;
const skippedSince = () => new Date(Date.now() - SKIPPED_DAYS * 86_400_000);
/** How many messages of a mailbox could not be read in the last 30 days. */
export const skippedMessages = (boxId: string) => db.$count(mailboxSkipped, and(eq(mailboxSkipped.mailboxId, boxId), gt(mailboxSkipped.createdAt, skippedSince())));
export const purgeSkipped = () => db.delete(mailboxSkipped).where(lte(mailboxSkipped.createdAt, skippedSince()));

/** Parses one message, matches it to a campaign send or contact, stores it and applies its effects. */
async function storeMessage(box: MailboxRow, uid: number, uidValidity: string, source: Buffer, parsed: ParsedMail, internalDate: Date | null, onStrayBounce: () => void, inJunk: boolean) {
  const from = senderOf(parsed);
  const fromEmail = toStorable(from.address).toLowerCase().slice(0, 320);
  const fromName = toDisplayName(toStorable(from.name)) || null;
  const subject = toStorable(parsed.subject ?? "").slice(0, 500);
  const raw = source.toString("utf8");
  // The server's arrival time; a sender's Date header could pin a message to the top.
  const receivedAt = internalDate ?? new Date();
  const key = toStorable(parsed.messageId ?? "").slice(0, 500) || `<${uid}.${uidValidity}${inJunk ? ".junk" : ""}@imap.${box.id}>`;
  const contentType = parsed.headers.get("content-type") as { value?: string } | string | undefined;
  const isReport = /multipart\/report/i.test(typeof contentType === "string" ? contentType : (contentType?.value ?? ""));

  if ((!from.among.length && isBounceSender(fromEmail)) || isReport) {
    if (inJunk) return false;
    const sent = await sentFor(messageIds(raw), box.id);
    if (!sent) {
      onStrayBounce();
      return false;
    }
    const status = bounceStatus(raw);
    const hard = status === "permanent" && receivedAt.getTime() - sent.sentAt.getTime() <= BOUNCE_WINDOW_MS;
    const stored = await db.transaction(async (tx) => {
      const person = await lockContact(tx, sent.contactId);
      if (!person) return false;
      const insert = await tx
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
        // A late one never counts for the sending guard, which asks for the plain word.
        body: `Delivery status: ${status}${status === "permanent" && !hard ? " (late)" : ""}`,
        kind: "bounce",
        handled: true,
        receivedAt,
      })
      .onConflictDoNothing()
      .returning({ id: reply.id });
      // It says nothing about an address the contact got since.
      if (insert.length && status === "permanent" && (sent.toEmail ?? person.email) === person.email) {
      await tx.update(contact).set({ emailStatus: "invalid", updatedAt: new Date() }).where(eq(contact.id, sent.contactId));
      await tx.update(campaignContact).set({ status: "stopped", stopReason: "bounced" }).where(and(eq(campaignContact.contactId, sent.contactId), eq(campaignContact.status, "active")));
    }
      return insert.length > 0;
    });
    // Only timely permanent reports count for the limits: a report can be forged, so others do not pause anything.
    if (stored && hard) await guardAfterBounce({ mailboxId: sent.mailboxId, campaignId: sent.campaignId });
    return stored;
  }

  // Together: a sender can name tens of thousands. The one answered comes first.
  const ids = messageIds([parsed.inReplyTo ?? "", ...[parsed.references ?? []].flat().slice(0, 1000)].join(" "));
  const sent = await sentFor(ids, box.id);
  const answered = sent ? null : await memberThreadFor(ids, box.id);
  // Not in a thread we started: accept it from a contact this mailbox wrote to (newest enrolment).
  const enrolment = sent
    ? { contactId: sent.contactId, campaignId: sent.campaignId, campaignContactId: sent.campaignContactId, sentMessageId: sent.id as string | null }
    : (answered ?? (await enrolmentFor([fromEmail, ...from.among], box.id, receivedAt)));
  const text = toStorable(parsed.text ?? "");
  // A thread we started proves itself (our Message-IDs are random); a From address alone can be forged.
  const verified = Boolean(sent || answered);
  const words = textForAi(text.slice(0, MAX_BODY));
  const optOut = asksToStop(words);
  // A "no" stays one when a help desk or an autoresponder sends it.
  const auto = !optOut && !refusesInside(words) && isAutoReply(
    {
      autoSubmitted: String(parsed.headers.get("auto-submitted") ?? "") || undefined,
      autoReply: parsed.headers.has("x-autoreply") || parsed.headers.has("x-autorespond"),
      precedence: String(parsed.headers.get("precedence") ?? "") || undefined,
    },
    subject,
  );
  const kind = inJunk ? "junk" : auto ? "auto_reply" : "reply";
  // An out-of-office in spam tells nobody anything.
  if (inJunk && auto) return false;
  // It may answer a message to a contact deleted since: nothing of it is kept, but a wish to be left alone is.
  if (optOut && !verified) await keepAwayFrom(ids, fromEmail, receivedAt);
  if (!enrolment) return false;
  const [recent] = await db
    .select({ n: count() })
    .from(reply)
    .where(
      and(
        eq(reply.contactId, enrolment.contactId),
        // Not the ticket mails of a help desk, which would bury the "no" after them.
        eq(reply.kind, kind),
        // Counted per kind: spoofed unverified mail cannot bury the contact's real in-thread reply.
        eq(reply.verified, verified),
        gt(reply.receivedAt, new Date(receivedAt.getTime() - 86_400_000)),
        lte(reply.receivedAt, receivedAt),
      ),
    );
  // A flood is still stored (and still stops sequences), but filed away and never classified by the AI.
  const flood = (recent?.n ?? 0) >= FLOOD_LIMIT;
  return db.transaction(async (tx) => {
    // The answer and what it stops, together: a retry would find it stored and stop nothing.
    const person = await lockContact(tx, enrolment.contactId);
    if (!person) {
      // Deleted while this one was read.
      if (optOut) await keepAwayFrom(ids, fromEmail, receivedAt, tx);
      return false;
    }
    // Moved out of spam, by a member or the server: it is an answer like any other now. What it stops, it stopped then.
    if (!inJunk && (await tx.update(reply).set({ kind }).where(and(eq(reply.mailboxId, box.id), eq(reply.messageId, key), eq(reply.kind, "junk"))).returning({ id: reply.id })).length) return true;
    // Only in their own words: a colleague who answers may mean something else.
    const wish = optOut && (fromEmail === person.email || fromEmail === sent?.toEmail);
    const insert = await tx
    .insert(reply)
    .values({
      mailboxId: box.id,
      ...enrolment,
      messageId: key,
      fromEmail,
      fromName,
      subject,
      body: text.slice(0, MAX_BODY),
      kind,
      handled: auto || flood,
      verified,
      receivedAt,
      ...(flood && { classifyAttempts: MAX_CLASSIFY_ATTEMPTS }),
      ...(wish && { category: "unsubscribe" as const, summary: "Prośba o wypisanie.", categorySetBy: "rule" as const, classifiedAt: new Date() }),
    })
    .onConflictDoNothing()
    .returning({ id: reply.id });
    if (insert.length === 0) return false;
    if (!auto) await stopForReply(tx, enrolment.campaignId, enrolment.contactId, verified);
    else if (enrolment.campaignContactId) await postponeUntilBack(tx, enrolment.campaignContactId, text, receivedAt);
    if (wish) await applyCategory(tx, { id: insert[0].id, contactId: enrolment.contactId, verified }, "unsubscribe");
    return true;
  });
}

/** Whoever changes what follows from a contact's answers takes the contact first, like its deletion; null when it is gone. */
async function lockContact(tx: Tx, contactId: string) {
  const [person] = await tx.select({ email: contact.email }).from(contact).where(eq(contact.id, contactId)).for("no key update");
  return person ?? null;
}

/** An answer to a message whose contact was deleted since: its sender stays away for good, if they are who we wrote to. */
async function keepAwayFrom(ids: string[], sender: string, receivedAt: Date, on: Executor = db) {
  if (!ids.length) return;
  // They may have signed up to a newsletter since: this answers it, too, whoever added them.
  const [wrote] = await on.select({ hash: goneMessage.emailHash }).from(goneMessage).where(and(inArray(goneMessage.messageId, ids), inArray(goneMessage.emailHash, addressHashes(sender)))).limit(1);
  if (!wrote) return;
  await decline(on, { emails: [sender] }, receivedAt);
  // A member added them again after that, or they signed up themselves.
  const [back] = await on.select({ id: contact.id }).from(contact).where(and(eq(contact.email, sender), or(gt(contact.createdAt, receivedAt), confirmedSince(contact.id, receivedAt))));
  if (back) return;
  await keepAway([{ hash: wrote.hash, unsubscribed: true }], on);
}
export const purgeGone = () => db.delete(goneMessage).where(lte(goneMessage.sentAt, new Date(Date.now() - 365 * 86_400_000)));

/** An out-of-office reply with a return date moves the next step to the business day after it (feature 025). */
async function postponeUntilBack(tx: Tx, campaignContactId: string, text: string, receivedAt: Date) {
  const back = returnDate(text, receivedAt);
  if (!back) return;
  const [row] = await tx
    .select({ zone: campaign.timeZone, fields: contact.customFields })
    .from(campaignContact)
    .innerJoin(campaign, eq(campaign.id, campaignContact.campaignId))
    .innerJoin(contact, eq(contact.id, campaignContact.contactId))
    .where(eq(campaignContact.id, campaignContactId));
  if (!row) return;
  // Midnight of that day where the recipient is; the campaign window then picks the hour.
  const resume = startOfDay(contactTimeZone(row.fields)?.zone ?? row.zone, new Date(back.getTime() + 12 * 3_600_000));
  await tx
    .update(campaignContact)
    .set({ nextSendAt: sql`greatest(${campaignContact.nextSendAt}, ${resume})` })
    .where(and(eq(campaignContact.id, campaignContactId), eq(campaignContact.status, "active")));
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

/** Sent, or without an answer from the server (or from us, after a crash): it may have arrived. */
const wentOut = or(inArray(memberMessage.status, ["sent", "sending"]), like(memberMessage.error, "uncertain%"));
/** A hand-written answer (feature 008) the message refers to: the thread continues the answered reply's. */
async function memberThreadFor(ids: string[], mailboxId: string) {
  if (ids.length === 0) return null;
  const [row] = await db
    .select({ contactId: reply.contactId, campaignId: reply.campaignId, campaignContactId: reply.campaignContactId, sentMessageId: reply.sentMessageId })
    .from(memberMessage)
    .innerJoin(reply, eq(reply.id, memberMessage.replyId))
    .where(and(inArray(memberMessage.messageId, ids), eq(memberMessage.mailboxId, mailboxId), wentOut))
    .orderBy(desc(memberMessage.sentAt))
    .limit(1);
  return row ?? null;
}

async function enrolmentFor(emails: string[], mailboxId: string, receivedAt: Date) {
  const [row] = await db
    .select({ contactId: campaignContact.contactId, campaignId: campaignContact.campaignId, campaignContactId: campaignContact.id })
    .from(campaignContact)
    .innerJoin(contact, eq(contact.id, campaignContact.contactId))
    .innerJoin(sentMessage, and(eq(sentMessage.campaignContactId, campaignContact.id), eq(sentMessage.mailboxId, mailboxId)))
    // Not a mail from before: of somebody deleted since and added again, or read again from the start.
    .where(and(or(inArray(contact.email, emails), inArray(sentMessage.toEmail, emails)), lte(campaignContact.enrolledAt, receivedAt)))
    .orderBy(desc(campaignContact.enrolledAt))
    .limit(1);
  return row ? { ...row, sentMessageId: null } : null;
}

/** A real reply stops the contact everywhere, and with the campaign option the rest of their company too. */
async function stopForReply(tx: Tx, campaignId: string | null, contactId: string, verified: boolean) {
  await tx
    .update(campaignContact)
    .set({ status: "stopped", stopReason: "replied" })
    .where(and(eq(campaignContact.contactId, contactId), eq(campaignContact.status, "active")));
  if (!campaignId) return;
  const [c] = await tx.select({ stop: campaign.stopOnCompanyReply }).from(campaign).where(eq(campaign.id, campaignId));
  const [person] = await tx.select({ email: contact.email }).from(contact).where(eq(contact.id, contactId));
  const domain = person?.email.split("@")[1] ?? "";
  // A spoofable sender must not be able to stop a whole company.
  if (!verified || !c?.stop || !domain || isFreeMailDomain(domain)) return;
  await tx.execute(
    sql`update ${campaignContact} set status = 'stopped', stop_reason = 'replied' where campaign_id = ${campaignId} and status = 'active' and contact_id in (select id from ${contact} where split_part(email, '@', 2) = ${domain})`,
  );
}

// ---- Classification

/** Classifies waiting replies (a few per run); failures are retried at the next runs, up to five times. */
export async function classifyPending(classifier: Classifier = classifyReply, opener?: ValueOpener) {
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
    const { category, summary } = result.value;
    let saved: boolean;
    try {
      saved = await db.transaction(async (tx) => {
        if (!(await lockContact(tx, r.contactId))) return false;
        const [updated] = await tx
          .update(reply)
          .set({ category, summary, categorySetBy: "ai", classifiedAt: new Date() })
          .where(and(eq(reply.id, r.id), isNull(reply.category)))
          .returning({ id: reply.id });
        if (updated) await applyCategory(tx, r, category);
        return Boolean(updated);
      });
    } catch (error) {
      if (databaseUnavailable(error)) throw error;
      // Counted like a failed classification, so one reply cannot cost an AI call at every run or hold up the rest.
      console.error(`replies: category of ${r.id} not saved (${errorCode(error) || "unknown"})`);
      await db.update(reply).set({ classifyAttempts: sql`${reply.classifyAttempts} + 1` }).where(eq(reply.id, r.id));
      continue;
    }
    if (saved) {
      if (VALUE_CATEGORIES.includes(category)) await offerValue(r.id, opener);
      done++;
    }
  }
  return done;
}

/**
 * Unsubscribe → blocklist (only for authenticated senders; the entry remembers the reply, so changing the
 * category lifts it); interested, meeting, question → lead "new" (an existing lead keeps its status). Runs in the
 * transaction that saves the category; the caller offers the value message afterwards, because that asks the AI.
 */
async function applyCategory(tx: Tx, r: { id: string; contactId: string; verified: boolean }, category: ReplyCategory) {
  if (category === "unsubscribe" && r.verified) {
    // Only the contact's own address and the one we wrote to: a forged From must not block a third party.
    const [person] = await tx
      .select({ email: contact.email, wroteTo: sentMessage.toEmail, at: reply.receivedAt })
      .from(reply)
      .innerJoin(contact, eq(contact.id, reply.contactId))
      .leftJoin(sentMessage, eq(sentMessage.id, reply.sentMessageId))
      .where(eq(reply.id, r.id));
    const addresses = person ? [...new Set([person.email, person.wroteTo ?? person.email])].sort() : [];
    if (person) await decline(tx, { contactIds: [r.contactId] }, person.at, true);
    // As old as the answer when they signed up to a newsletter after it: that goes on.
    if (person && addresses.length) await tx.insert(suppression).values(addresses.map((value) => ({ kind: "email" as const, value, replyId: r.id, createdAt: sql`case when ${confirmedSince(sql`${r.contactId}::uuid`, person.at)} then ${sql.param(person.at, suppression.createdAt)}::timestamp else now() end` }))).onConflictDoNothing();
  } else {
    await tx.delete(suppression).where(eq(suppression.replyId, r.id));
    // Another verified or member-set unsubscribe from the same contact keeps them blocked.
    const [other] = await tx
      .select({ id: reply.id })
      .from(reply)
      .where(and(eq(reply.contactId, r.contactId), eq(reply.category, "unsubscribe"), ne(reply.id, r.id), or(eq(reply.verified, true), eq(reply.categorySetBy, "member"))))
      .limit(1);
    // It was no "no" after all. One they said in another way has another time.
    await tx.update(contact).set({ declinedAt: null }).where(and(eq(contact.id, r.contactId), sql`${contact.declinedAt} = (select r.received_at from ${reply} r where r.id = ${r.id})`));
    if (other) await applyCategory(tx, { ...other, contactId: r.contactId, verified: true }, "unsubscribe");
  }
  if (LEAD_CATEGORIES.includes(category)) {
    await advanceLead(r.contactId, null, "new", null, tx);
  }
  if (!VALUE_CATEGORIES.includes(category)) await withdrawValue(r.id, tx);
}

/** A member's category; a member's unsubscribe blocks even an unverified sender (they read the message). */
export async function setReplyCategory(id: string, category: ReplyCategory, opener?: ValueOpener): Promise<Result> {
  const saved = await db.transaction(async (tx) => {
    const [of] = await tx.select({ contactId: reply.contactId }).from(reply).where(eq(reply.id, id));
    if (!of || !(await lockContact(tx, of.contactId))) return false;
    const [row] = await tx
      .update(reply)
      .set({ category, categorySetBy: "member", classifiedAt: new Date() })
      .where(and(eq(reply.id, id), eq(reply.kind, "reply")))
      .returning({ id: reply.id, contactId: reply.contactId });
    if (row) await applyCategory(tx, { ...row, verified: true }, category);
    return Boolean(row);
  });
  if (!saved) return { ok: false, error: "not_found" };
  if (VALUE_CATEGORIES.includes(category)) await offerValue(id, opener);
  return { ok: true };
}

export async function setReplyHandled(id: string, handled: boolean): Promise<Result> {
  const [row] = await db.update(reply).set({ handled }).where(eq(reply.id, id)).returning({ id: reply.id });
  return row ? { ok: true } : { ok: false, error: "not_found" };
}

/** "This is no spam": from now on it is an answer like any other, for the AI, the statistics and the connected apps. */
export async function confirmFromJunk(id: string): Promise<Result> {
  const [row] = await db.update(reply).set({ kind: "reply" }).where(and(eq(reply.id, id), eq(reply.kind, "junk"))).returning({ id: reply.id });
  return row ? { ok: true } : { ok: false, error: "not_found" };
}

// ---- Queries

export type InboxFilter = { category?: ReplyCategory | "unclassified"; campaignId?: string; kind?: (typeof REPLY_KINDS)[number]; showHandled?: boolean; valuePending?: boolean };

export function listReplies(filter: InboxFilter) {
  // Answers from spam are listed with the others, marked.
  const conditions = [!filter.kind || filter.kind === "reply" ? inArray(reply.kind, ["reply", "junk"]) : eq(reply.kind, filter.kind)];
  if (!filter.showHandled) conditions.push(eq(reply.handled, false));
  if (filter.category === "unclassified") conditions.push(isNull(reply.category));
  else if (filter.category) conditions.push(eq(reply.category, filter.category));
  if (filter.campaignId) conditions.push(eq(reply.campaignId, filter.campaignId));
  if (filter.valuePending) conditions.push(valuePendingSql);
  return db
    .select({
      id: reply.id,
      kind: reply.kind,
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
      valuePending: valuePendingSql,
    })
    .from(reply)
    .innerJoin(contact, eq(contact.id, reply.contactId))
    .leftJoin(campaign, eq(campaign.id, reply.campaignId))
    .where(and(...conditions))
    .orderBy(desc(reply.receivedAt))
    .limit(200);
}

export async function unhandledCount() {
  const [{ total }] = await db.select({ total: count() }).from(reply).where(and(inArray(reply.kind, ["reply", "junk"]), eq(reply.handled, false)));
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
      .where(and(eq(reply.contactId, r.contact.id), r.reply.campaignId ? eq(reply.campaignId, r.reply.campaignId) : eq(reply.id, id)))
      // The one that was opened, and the newest of the others.
      .orderBy(desc(eq(reply.id, id)), desc(reply.receivedAt))
      .limit(200),
  ]);
  const thread = [
    ...ours.map((m) => ({ ...m, from: "us" as const, fromEmail: null, verified: true, sentBy: null as string | null })),
    ...handWritten.map((m) => ({ ...m, from: "us" as const, fromEmail: null, verified: true, sentBy: m.sentBy ?? "—" })),
    ...theirs.map((m) => ({ ...m, from: "them" as const, sentBy: null as string | null })),
  ].sort((a, b) => a.at.getTime() - b.at.getTime());
  return { ...r, thread };
}


