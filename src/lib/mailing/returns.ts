import { and, eq, isNotNull, isNull, lt, ne, or } from "drizzle-orm";
import { type BOUNCES, brandSender, contact, outgoingMail, suppression } from "@/db/schema";
import { databaseUnavailable, db, errorCode } from "@/lib/db";
import { eachAlone } from "@/lib/each-alone";
import { fetchInbox, type InboxCursor, type InboxFilter, type InboxHandlers, mapConnectionError } from "@/lib/mail-connection";
import { isBounceSender } from "@/lib/reply-parse";
import { decryptSecret } from "@/lib/secrets";
import { returnsPasswordAad } from "./brands";
import { guardSender } from "./guard";
import { decline } from "./subscriptions";
import { bounceKind, referredMail } from "./queue";

// Bounces and complaints that come back by mail, read from the mailbox a member set for the sender. Reports only ever
// change a message this sender really sent, known by our own signed mark or by its Message-ID, which only we and its
// recipient know. Nothing of a report is stored: it may quote the whole message.

type Box = typeof brandSender.$inferSelect;
export type ReturnsFetcher = (box: Box, cursor: InboxCursor, filter: InboxFilter, handlers: InboxHandlers) => Promise<boolean | null | void>;
/** The report and the headers of the message it is about stand near the beginning, after words in plain text and HTML. */
export const REPORT_BYTES = 256 * 1024;
/** Outlook's report is a plain mail with the message attached. */
const OUTLOOK_REPORTS = "staff@hotmail.com";
const LOGIN_AGAIN_MS = 3_600_000;
/** Whoever got a message can write a report about it at any time later; servers report within two days. */
const IN_TIME_MS = 48 * 3_600_000;

const imapFetcher: ReturnsFetcher = async (box, cursor, filter, handlers) =>
  fetchInbox({ host: box.imapHost as string, port: box.imapPort as number }, { username: box.imapUsername as string, password: decryptSecret(box.imapPassword as string, returnsPasswordAad(box.id)) }, cursor, filter, handlers);

// ---- Reading a report. Line by line, without patterns that run over the whole text: anybody can send one here.

/** The value of the first header `name` in `lines` with its folded lines; "" without one. */
function field(lines: string[], name: string): string {
  const at = lines.findIndex((line) => line.slice(0, name.length + 1).toLowerCase() === `${name}:`);
  if (at === -1) return "";
  let end = at + 1;
  while (end < lines.length && /^[ \t]/.test(lines[end])) end++;
  return [lines[at].slice(name.length + 1), ...lines.slice(at + 1, end)].join(" ").trim().slice(0, 1000);
}
const upTo = (lines: string[], stop: (line: string) => boolean) => {
  const end = lines.findIndex(stop);
  return end === -1 ? lines : lines.slice(0, end);
};
/** What follows the headers of the first part whose type is one of `types`. */
function part(lines: string[], ...types: string[]): string[] | null {
  const at = lines.findIndex((line) => /^content-type:/i.test(line) && types.includes(line.slice(13, 100).split(";")[0].trim().toLowerCase()));
  if (at === -1) return null;
  const rest = lines.slice(at);
  return rest.slice(upTo(rest, (line) => line === "").length + 1);
}

export type Report = { kind: (typeof BOUNCES)[number] | "complaint"; id: string | null; messageId: string | null };
/** What a message of the returns mailbox reports; null for any other mail. */
export function readReport(raw: string): Report | null {
  const lines = raw.split(/\r?\n/);
  const head = upTo(lines, (line) => line === "");
  const body = lines.slice(head.length + 1);
  const type = field(head, "content-type").toLowerCase();
  const returned = part(body, "message/rfc822", "text/rfc822-headers", "message/global", "message/global-headers");
  // Only the headers of the message that came back: its text and other mail quoted in it say nothing.
  const original = returned ? upTo(returned, (line) => line === "") : body;
  // No control characters: Postgres refuses NUL.
  const about = { id: referredMail(field(original, "x-mailocean-ref")), messageId: /<[^<>\s@\u0000-\u001f]{1,200}@[^<>\s\u0000-\u001f]{1,200}>/.exec(field(original, "message-id"))?.[0] ?? null };
  if (type.startsWith("multipart/report")) {
    if (type.includes("feedback-report")) return /^(abuse|fraud)\b/i.test(field(body, "feedback-type")) ? { kind: "complaint", ...about } : null;
    // One about each recipient; ours have one. Read receipts, "delivered" and "delayed" are reports too.
    const status = part(body, "message/delivery-status", "message/global-delivery-status");
    if (!status || field(status, "action").toLowerCase() !== "failed") return null;
    return { kind: bounceKind(`${field(status, "status")} ${field(status, "diagnostic-code")}`), ...about };
  }
  const sender = field(head, "from");
  const from = (/<([^<>]*)>[^<>]*$/.exec(sender)?.[1] ?? sender).trim().toLowerCase();
  if (from === OUTLOOK_REPORTS) return returned && about.id ? { kind: "complaint", ...about } : null;
  if (!isBounceSender(from)) return null;
  // Older servers write in plain words, before the message they return.
  const words = upTo(body, (line) => /^(x-mailocean-ref|message-id):/i.test(line)).slice(0, 200).join(" ").slice(0, 20_000);
  return { kind: bounceKind(words), ...about };
}

/** As with an unsubscribe: newsletters end and cold mail is blocked. What they confirm themselves after the report stands. */
const refuseAll = (contactId: string, at: Date) =>
  db.transaction(async (tx) => {
    const [person] = await tx.select({ email: contact.email }).from(contact).where(eq(contact.id, contactId)).for("no key update");
    if (!person) return;
    await decline(tx, { contactIds: [contactId] }, at);
    // A block that hangs on a reply would go with a change of its category.
    await tx.insert(suppression).values({ kind: "email", value: person.email, newsletter: true, createdAt: at }).onConflictDoUpdate({ target: [suppression.kind, suppression.value], set: { replyId: null } });
  });

/** Writes a report down at the message it is about. False: it is about none of this sender's. */
export async function applyReport(senderId: string, report: Report, at: Date): Promise<boolean> {
  const by = report.id ? eq(outgoingMail.id, report.id) : report.messageId ? eq(outgoingMail.messageId, report.messageId) : null;
  if (!by) return false;
  const [mail] = await db.select({ id: outgoingMail.id, contactId: outgoingMail.contactId, sentAt: outgoingMail.attemptedAt }).from(outgoingMail).where(and(eq(outgoingMail.senderId, senderId), by));
  if (!mail?.sentAt) return false;
  const mine = eq(outgoingMail.id, mail.id);
  if (report.kind === "complaint") {
    await db.update(outgoingMail).set({ complainedAt: at }).where(and(mine, isNull(outgoingMail.complainedAt)));
    // Whoever calls a newsletter spam wants no other.
    if (mail.contactId) await refuseAll(mail.contactId, at);
  } else if (report.kind !== "soft" && at.getTime() - mail.sentAt.getTime() <= IN_TIME_MS)
    // Not one from before a member allowed the address again: a mailbox may be read from the start once more.
    await db.update(outgoingMail).set({ bounce: report.kind, bouncedAt: at }).where(and(mine, or(isNull(outgoingMail.bounce), and(eq(outgoingMail.bounce, "soft"), lt(outgoingMail.bouncedAt, at)))));
  else await db.update(outgoingMail).set({ bounce: "soft", bouncedAt: at }).where(and(mine, isNull(outgoingMail.bounce)));
  return true;
}

async function pollReturns(box: Box, fetcher: ReturnsFetcher) {
  // Changed by a member while this runs: then nothing learned from the old mailbox counts.
  const same = and(eq(brandSender.id, box.id), eq(brandSender.updatedAt, box.updatedAt));
  let applied = 0;
  const begun = new Date();
  let all: boolean | null | void;
  try {
    all = await fetcher(box, { uidValidity: box.imapUidValidity, lastUid: box.imapLastUid, since: box.returnsSince as Date }, (h) => (isBounceSender(h.from) || h.from === OUTLOOK_REPORTS || h.contentType.startsWith("multipart/report") ? REPORT_BYTES : 0), {
      message: async (m) => {
        try {
          const report = readReport(m.source.toString("utf8"));
          if (report && (await applyReport(box.id, report, m.receivedAt ?? new Date()))) applied++;
        } catch (error) {
          // A lost database stops the run, so the message comes again. Anything else would fail every time.
          if (databaseUnavailable(error)) throw error;
          console.error(`returns-poll: message ${m.uid} of sender ${box.id} left out (${errorCode(error) || "unreadable"})`);
        }
      },
      skipped: async (_, uid, reason) => console.error(`returns-poll: message ${uid} of sender ${box.id} left out (${reason})`),
      progress: async (uidValidity, lastUid) => {
        const [row] = await db.update(brandSender).set({ imapUidValidity: uidValidity, imapLastUid: lastUid, returnsError: null, returnsCheckedAt: new Date() }).where(same).returning({ id: brandSender.id });
        if (!row) throw new Error("the sender was changed");
      },
    });
  } catch (error) {
    await db.update(brandSender).set({ returnsError: mapConnectionError(error), returnsCheckedAt: new Date() }).where(same);
    throw error;
  } finally {
    // Once for all of them, also when the mailbox failed on the way.
    if (applied) await guardSender(box.id);
  }
  // Only now, after the guard: more people get their first newsletter once this is known (`take`).
  if (all !== false) await db.update(brandSender).set({ returnsReadAt: begun }).where(same);
  return applied;
}

/** Every 5 minutes: each sender's returns mailbox, one with a refused login only every hour. */
export async function pollAllReturns(fetcher: ReturnsFetcher = imapFetcher, signal?: AbortSignal) {
  const boxes = await db
    .select()
    .from(brandSender)
    .where(and(isNotNull(brandSender.imapHost), or(isNull(brandSender.returnsError), ne(brandSender.returnsError, "wrong_password"), lt(brandSender.returnsCheckedAt, new Date(Date.now() - LOGIN_AGAIN_MS)))));
  let applied = 0;
  const poll = async (box: Box) => {
    // Added after the wait: `applied += await …` would forget what the others found meanwhile.
    const found = await pollReturns(box, fetcher);
    applied += found;
  };
  await Promise.all(boxes.map((box) => eachAlone(`returns-poll: sender ${box.id}`, [box], poll, signal)));
  return { senders: boxes.length, applied };
}
