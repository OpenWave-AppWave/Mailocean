import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, gte, isNotNull, isNull, lt, lte, ne, not, or, sql } from "drizzle-orm";
import { apiKey, brand, brandSender, newsletter, type OUTGOING_ERRORS, outgoingMail, signupRequest } from "@/db/schema";
import { toDisplayName } from "@/lib/compose-message";
import { db, withoutQueryValues } from "@/lib/db";
import { eachAlone } from "@/lib/each-alone";
import { erasedAmong } from "@/lib/erased-address";
import { decryptSecret } from "@/lib/secrets";
import { dkimFor, type SendOutcome, type Sender, smtpSender } from "@/lib/sending";
import { startOfDay } from "@/lib/time";
import { checkSender, senderPasswordAad } from "./brands";
import { guardSender } from "./guard";
import { chooseWinners, finishNewsletters, newsletterMessage, stillWanted } from "./newsletters";
import { advanceSeries } from "./series";
import { bounceKind, DAY_ZONE, mailReference, type Payload, payloadAad, refusedBefore, refusedForGood } from "./queue";

// The brands' queue. A message is taken in a short transaction that holds its sender, so any number of runners (the
// worker and the web after a request) share the limits and never take the same one.

/** At one server at a time. */
const AT_ONCE = 3;
/** Longer than one sending can take; the place of one that died is free again after it. */
const IN_FLIGHT_MS = 2 * 60_000;
const DIED_MS = 10 * 60_000;
const RETRY_MINUTES = [1, 5, 15, 30];
/** Greylisting servers take a message from a stranger only after a while. */
const MAX_REFUSALS = 5;
/** A sign-in link or a receipt from yesterday helps nobody. */
const GIVE_UP_MS = 24 * 3_600_000;
/** Messages in a row that a server took without a word before nothing more goes to it (as for mailboxes). */
const SILENT = 3;
/** When a sender that stopped is tried again: often a refused login would lock the account. */
const CHECK_AGAIN_MS = { auth_failed: 3_600_000, connection_failed: 5 * 60_000 };
/** The next minute goes on: the worker runs one tick at a time, and the web must be able to stop. */
const TICK_MS = 50_000;
const KEPT_DAYS = 90;
const SIGNUP_MS = 48 * 3_600_000;

type Row = typeof outgoingMail.$inferSelect;
type Box = typeof brandSender.$inferSelect;

/** It was on its way when its key was revoked, and came back to the queue. */
const ofRevokedKey = sql`exists (select 1 from ${apiKey} k where k.id = "outgoing_mail"."key_id" and k.revoked_at is not null)`;

/**
 * To addresses the brand never wrote to and nobody confirmed, such as those of a file: a part, then time to hear from the
 * servers. It counts back from the last time the returns were read: while nobody can read them, the next part waits.
 */
const PORTION = 300;
const PORTION_MS = 30 * 60_000;
/** A newsletter waits for a sender that stopped; one that found no way out for three days is given up. */
const MAX_ATTEMPTS = 150;
/** Paused, or waiting for the better of two subjects. */
const heldBack = sql`("outgoing_mail"."newsletter_id" is not null and not exists (select 1 from ${newsletter} n where n.id = "outgoing_mail"."newsletter_id" and n.status = 'active' and (n.subject_b is null or "outgoing_mail"."variant" is not null or n.winner is not null)))`;

/** Takes the next message this sender may send now; null when there is none or a limit is reached. */
const take = (senderId: string) =>
  db.transaction(async (tx): Promise<{ box: Box; row: Row } | null> => {
    const [box] = await tx.select().from(brandSender).where(and(eq(brandSender.id, senderId), eq(brandSender.status, "ok"), isNull(brandSender.autoPause), sql`not exists (select 1 from ${brand} b where b.id = "brand_sender"."brand_id" and b.stopped_at is not null)`)).for("update");
    if (!box) return null;
    const now = new Date();
    const ago = (ms: number) => new Date(now.getTime() - ms);
    const today = startOfDay(DAY_ZONE, now);
    const since = (from: Date, extra = sql``) => sql<number>`(count(*) filter (where ${outgoingMail.attemptedAt} >= ${sql.param(from, outgoingMail.attemptedAt)} ${extra}))::int`;
    const [used] = await tx
      .select({ inFlight: since(ago(IN_FLIGHT_MS), sql`and ${outgoingMail.status} = 'sending'`), minute: since(ago(60_000)), day: since(today) })
      .from(outgoingMail)
      .where(and(eq(outgoingMail.senderId, senderId), gte(outgoingMail.attemptedAt, new Date(Math.min(today.getTime(), now.getTime() - IN_FLIGHT_MS)))));
    if (used.inFlight >= AT_ONCE || used.minute >= box.perMinute) return null;
    const heard = new Date((box.returnsReadAt?.getTime() ?? PORTION_MS) - PORTION_MS);
    const portionFull = !box.imapHost || (await tx.$count(outgoingMail, and(eq(outgoingMail.senderId, senderId), eq(outgoingMail.unproven, true), gte(outgoingMail.attemptedAt, heard)))) >= PORTION;
    // On a full day only those that have their place in it already: a message that failed for now must not wait for midnight.
    const placed = used.day >= box.dailyLimit ? gte(outgoingMail.attemptedAt, today) : undefined;
    const [next] = await tx.select({ id: outgoingMail.id }).from(outgoingMail).where(and(eq(outgoingMail.senderId, senderId), eq(outgoingMail.status, "queued"), lte(outgoingMail.nextAttemptAt, now), not(ofRevokedKey), not(heldBack), portionFull ? eq(outgoingMail.unproven, false) : undefined, placed)).orderBy(sql`${outgoingMail.kind} = 'confirmation'`, asc(outgoingMail.unproven), sql`${outgoingMail.attemptedAt} is null`, asc(outgoingMail.nextAttemptAt)).limit(1).for("update", { skipLocked: true });
    if (!next) return null;
    const [row] = await tx.update(outgoingMail).set({ status: "sending", attempts: sql`${outgoingMail.attempts} + 1`, attemptedAt: now, messageId: null }).where(eq(outgoingMail.id, next.id)).returning();
    return { box, row };
  });

/** Asked again in the write before the handover: a stop counts from that moment, also for what was taken before it. */
const notStopped = sql`not exists (select 1 from ${brandSender} s join ${brand} b on b.id = s.brand_id where s.id = "outgoing_mail"."sender_id" and (s.auto_pause is not null or b.stopped_at is not null))`;

/** Sends one taken message and writes down how it went. False: the server has a problem, so the rest waits. */
async function deliver(box: Box, row: Row, sender: Sender): Promise<boolean> {
  const mine = and(eq(outgoingMail.id, row.id), eq(outgoingMail.status, "sending"), eq(outgoingMail.attempts, row.attempts));
  const settle = (values: Partial<typeof outgoingMail.$inferInsert>) => db.update(outgoingMail).set(values).where(mine);
  let to = "";
  // Erased while it was on its way in: the log forgets the address here.
  const finish = async (status: "sent" | "failed", error: (typeof OUTGOING_ERRORS)[number] | null, more: Partial<typeof outgoingMail.$inferInsert> = {}) => settle({ ...more, status, error, payload: null, ...(status === "sent" && { acceptedAt: new Date() }), ...((await erasedAmong([to])).size && { toEmail: null }) });
  const later = () => settle({ status: "queued", error: "sender_failed", messageId: null, nextAttemptAt: new Date(Date.now() + RETRY_MINUTES[Math.min(row.attempts, RETRY_MINUTES.length) - 1] * 60_000) });

  let outcome: SendOutcome;
  try {
    // A newsletter is made for each person now, so that whoever said "no" a moment ago does not get it.
    const payload = row.kind === "newsletter" ? await newsletterMessage(row) : (JSON.parse(decryptSecret(row.payload as string, payloadAad(row.id))) as Payload);
    to = payload?.to ?? "";
    // Nobody is asked, so it counts for no limit and against nobody. One write: a row on its way always has its time.
    if (!payload || (row.kind === "newsletter" && (await refusedForGood(row.brandId, to)))) {
      await settle({ status: "skipped", attemptedAt: null });
      return true;
    }
    // Found out while this one waited.
    if (await refusedForGood(row.brandId, to)) {
      await finish("failed", "address_refused", { attemptedAt: null });
      return true;
    }
    const server = { host: box.host, port: box.port };
    const credentials = { username: box.username, password: decryptSecret(box.password, senderPasswordAad(box.id)) };
    const dkim = await dkimFor({ domainId: box.domainId, provider: "generic" });
    const messageId = `<${randomUUID()}@${box.fromEmail.split("@")[1]}>`;
    // From here on a crash means that it may have gone out.
    const [still] = await db.update(outgoingMail).set({ messageId, ...(row.kind === "newsletter" && { toEmail: to }) }).where(and(mine, notStopped, row.kind === "newsletter" ? stillWanted : undefined)).returning({ id: outgoingMail.id });
    if (!still) {
      // Not wanted any more, or held back since a moment ago: the next look at it decides.
      await settle({ status: "queued", attemptedAt: null });
      return true;
    }
    outcome = await sender({
      smtp: server,
      imap: server,
      copyToSent: false,
      returnTo: box.returnEmail ?? undefined,
      credentials,
      // Some services give the mail an id and a date of their own, which would break a signature over them.
      dkim: dkim && { ...dkim, skipFields: "message-id:date" },
      from: { name: toDisplayName(box.fromName), address: box.fromEmail },
      to: { name: toDisplayName(payload.name), address: payload.to },
      message: { messageId, inReplyTo: null, subject: payload.subject, text: payload.text, html: payload.html, headers: { ...payload.headers, "X-MailOcean-Ref": mailReference(row.id), ...(box.replyTo && { "Reply-To": box.replyTo }) } },
    });
  } catch (error) {
    // Nothing was handed to a server: `smtpSender` reports what a server says as an outcome.
    await later();
    throw error;
  }
  if (outcome.ok) {
    await finish("sent", null);
    return true;
  }
  switch (outcome.kind) {
    case "uncertain":
      await finish("sent", "unconfirmed");
      if (await silent(box.id)) await mark(box, "connection_failed", "timeout");
      return false;
    case "bounce":
    case "contact":
      // A rule of the server says nothing about the address: tried again.
      if (outcome.kind === "bounce" && bounceKind(outcome.status ?? outcome.code.replace("smtp_", "")) !== "soft") {
        const kind = bounceKind(outcome.status ?? "550");
        // Many servers give no finer code for "no such user": refused twice, a day apart, is as good.
        const dead = kind === "hard" || (await refusedBefore(row.brandId, to));
        await finish("failed", "address_refused", { bounce: dead ? "hard" : kind, bouncedAt: new Date() });
        await guardSender(box.id);
      } else await (row.attempts >= MAX_REFUSALS ? finish("failed", "message_refused") : later());
      return true;
    case "auth":
      await mark(box, "auth_failed", outcome.code);
      break;
    // "sender" and "transient" are the server's trouble with us, or with itself: tried again until the message is too old.
  }
  await later();
  return false;
}

async function silent(senderId: string) {
  const last = await db.select({ error: outgoingMail.error }).from(outgoingMail).where(and(eq(outgoingMail.senderId, senderId), isNotNull(outgoingMail.attemptedAt), ne(outgoingMail.status, "sending"))).orderBy(desc(outgoingMail.attemptedAt)).limit(SILENT);
  return last.length === SILENT && last.every((row) => row.error === "unconfirmed");
}

/** Only while it is still the server and login that answered. */
const mark = (box: Box, status: Box["status"], statusDetail: string | null) => db.update(brandSender).set({ status, statusDetail, checkedAt: new Date() }).where(and(eq(brandSender.id, box.id), eq(brandSender.updatedAt, box.updatedAt)));

/** Sends all that may go out now; every brand on its own, so that one slow server holds up nobody else. */
export async function sendDueMail(sender: Sender = smtpSender, signal: AbortSignal = AbortSignal.timeout(TICK_MS)) {
  const due = await db.selectDistinct({ id: outgoingMail.senderId }).from(outgoingMail).where(and(eq(outgoingMail.status, "queued"), lte(outgoingMail.nextAttemptAt, new Date()), isNotNull(outgoingMail.senderId)));
  let handled = 0;
  await Promise.all(
    due.map(async ({ id }) => {
      try {
        while (!signal.aborted) {
          const taken = await withoutQueryValues(take(id as string));
          if (!taken) return;
          handled++;
          if (!(await withoutQueryValues(deliver(taken.box, taken.row, sender)))) return;
        }
      } catch (error) {
        console.error(`mailing: sender ${id} failed (${error instanceof Error ? error.name : "unknown"})`);
      }
    }),
  );
  return handled;
}

/** Every minute: puts right what a crash left, gives up on what is too old, tries stopped senders again, sends. */
export async function runMailingTick(sender: Sender = smtpSender, signal?: AbortSignal) {
  const ago = (ms: number) => new Date(Date.now() - ms);
  const died = and(eq(outgoingMail.status, "sending"), lt(outgoingMail.attemptedAt, ago(DIED_MS)));
  await db.update(outgoingMail).set({ status: "sent", error: "unconfirmed", payload: null }).where(and(died, isNotNull(outgoingMail.messageId)));
  await db.update(outgoingMail).set({ status: "queued" }).where(and(died, isNull(outgoingMail.messageId)));
  // Nobody confirmed these within two days: whoever's address it was, they did not ask for anything.
  await db.delete(signupRequest).where(lt(signupRequest.expiresAt, new Date()));
  await db.update(outgoingMail).set({ toEmail: null }).where(and(eq(outgoingMail.kind, "confirmation"), isNotNull(outgoingMail.toEmail), ne(outgoingMail.status, "queued"), lt(outgoingMail.createdAt, ago(SIGNUP_MS))));
  await db.update(outgoingMail).set({ status: "failed", error: "key_revoked", payload: null }).where(and(eq(outgoingMail.status, "queued"), ofRevokedKey));
  // Without a sender: it was removed. A paused series may get another one.
  await db.update(outgoingMail).set({ status: "failed", error: "sender_failed", payload: null }).where(and(eq(outgoingMail.status, "queued"), or(and(isNull(outgoingMail.senderId), sql`not exists (select 1 from ${newsletter} n where n.id = "outgoing_mail"."newsletter_id" and n.series_id is not null and n.status = 'paused')`), and(ne(outgoingMail.kind, "newsletter"), lt(outgoingMail.createdAt, ago(GIVE_UP_MS))), gte(outgoingMail.attempts, MAX_ATTEMPTS))));
  await chooseWinners();
  await advanceSeries();
  await finishNewsletters();
  const stopped = await db.select({ brandId: brandSender.brandId, stream: brandSender.stream }).from(brandSender).where(or(...(["auth_failed", "connection_failed"] as const).map((status) => and(eq(brandSender.status, status), lt(brandSender.checkedAt, ago(CHECK_AGAIN_MS[status]))))));
  const enough = AbortSignal.any([AbortSignal.timeout(TICK_MS), ...(signal ? [signal] : [])]);
  const [handled] = await Promise.all([sendDueMail(sender, enough), ...stopped.map((one) => eachAlone("mailing: sender check", [one], ({ brandId, stream }) => checkSender(brandId, stream), signal))]);
  return handled;
}

/** A newsletter's rows stay for its results, without the addresses. */
export async function purgeMail() {
  const old = lt(outgoingMail.createdAt, sql`now() - make_interval(days => ${KEPT_DAYS})`);
  await db.delete(outgoingMail).where(and(old, ne(outgoingMail.kind, "newsletter")));
  await db.update(outgoingMail).set({ toEmail: null }).where(and(old, isNotNull(outgoingMail.toEmail)));
}
