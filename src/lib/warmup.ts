import { randomUUID } from "node:crypto";
import { and, count, desc, eq, gte, inArray, isNotNull, isNull, lt, lte, or, sql } from "drizzle-orm";
import { mailbox, warmupMessage } from "@/db/schema";
import { toDisplayName } from "@/lib/compose-message";
import { db } from "@/lib/db";
import { credentialsOf } from "@/lib/mailbox-credentials";
import { inspectWarmup, mapConnectionError, type WarmupPlacement, withDeadline } from "@/lib/mail-connection";
import { countOutside, dkimFor, type Sender, type SendOutcome, smtpSender, uncount } from "@/lib/sending";
import type { Result } from "@/lib/team";
import { localClock, startOfDay } from "@/lib/time";
import { warmupMessage as composeWarmup, warmupReply } from "@/lib/warmup-content";

type MailboxRow = typeof mailbox.$inferSelect;
export type Inspector = (box: MailboxRow, messageIds: string[]) => Promise<Map<string, WarmupPlacement>>;

const ZONE = "Europe/Warsaw";
const WINDOW = { start: 7 * 60, end: 20 * 60 };
const START = 2;
const STEP = 2;
const INSPECT_AFTER_MS = 2 * 60_000;
const MISSING_AFTER_MS = 6 * 60 * 60_000;
const DAY_MS = 86_400_000;
const PROBE_DEADLINE_MS = 60_000;
export const WARMUP_LIMITS = { dailyMax: { min: 5, max: 40 }, replyRate: { min: 0, max: 50 } } as const;

export const imapInspector: Inspector = async (box, ids) => inspectWarmup({ host: box.imapHost, port: box.imapPort }, await credentialsOf(box), ids);

const domainOf = (email: string) => email.split("@")[1] ?? "";

/** Day of warm-up (0 = the day it was turned on) in Warsaw days. */
export function warmupDay(startedAt: Date | null, now: Date) {
  if (!startedAt) return 0;
  return Math.max(0, Math.round((startOfDay(ZONE, now).getTime() - startOfDay(ZONE, startedAt).getTime()) / DAY_MS));
}

/** New warm-up messages a mailbox may send today: 2 on the first day, 2 more each day, up to its maximum. */
export function warmupQuota(startedAt: Date | null, dailyMax: number, now: Date) {
  return startedAt ? Math.min(dailyMax, START + STEP * warmupDay(startedAt, now)) : 0;
}

/** Sends one warm-up message (or, with `parent`, an answer in its thread) and records it. */
async function sendWarmup(
  from: MailboxRow,
  to: MailboxRow,
  sender: Sender,
  random: () => number,
  now: Date,
  parent: { id: string; messageId: string; subject: string } | null,
) {
  const content = parent ? { subject: `Re: ${parent.subject.replace(/^re:\s*/i, "")}`, text: warmupReply(from.displayName, random) } : composeWarmup(from.displayName, random);
  const messageId = `<${randomUUID()}@${domainOf(from.email)}>`;
  const credentials = await credentialsOf(from);
  const dkim = await dkimFor(from);
  const [row] = await db
    .insert(warmupMessage)
    .values({ fromMailboxId: from.id, toMailboxId: to.id, parentId: parent?.id ?? null, messageId, subject: content.subject, status: "sending", sentAt: now })
    .returning({ id: warmupMessage.id });
  let outcome: SendOutcome;
  try {
    outcome = await sender({
      smtp: { host: from.smtpHost, port: from.smtpPort },
      imap: { host: from.imapHost, port: from.imapPort },
      credentials,
      dkim,
      // Warm-up mail stays out of Sent, as it stays out of the inbox.
      copyToSent: false,
      from: { name: toDisplayName(from.displayName), address: from.email },
      to: { name: toDisplayName(to.displayName), address: to.email },
      message: {
        messageId,
        subject: content.subject,
        text: content.text,
        headers: parent ? { "In-Reply-To": parent.messageId, References: parent.messageId } : {},
        inReplyTo: parent?.messageId ?? null,
      },
    });
  } catch {
    outcome = { ok: false, kind: "transient", code: "exception" };
  }
  await db
    .update(warmupMessage)
    .set(outcome.ok || outcome.kind === "uncertain" ? { status: "sent" } : { status: "failed", error: outcome.code })
    .where(eq(warmupMessage.id, row.id));
  if (!outcome.ok) console.error(`warmup: send from ${from.id} failed (${outcome.code})`);
  return outcome.ok;
}

/** Messages a mailbox sent today for warm-up, answers included: the quota covers both. */
async function sentTodayFrom(boxId: string, today: Date) {
  const [{ total }] = await db
    .select({ total: count() })
    .from(warmupMessage)
    .where(and(eq(warmupMessage.fromMailboxId, boxId), inArray(warmupMessage.status, ["sending", "sent"]), gte(warmupMessage.sentAt, today)));
  return total;
}

/** A recipient that answered nothing in its last five warm-up arrivals is not ours to write to: stop it. */
async function stopIfUnreachable(boxId: string) {
  const last = await db
    .select({ placement: warmupMessage.placement })
    .from(warmupMessage)
    .where(and(eq(warmupMessage.toMailboxId, boxId), isNotNull(warmupMessage.placement)))
    .orderBy(desc(warmupMessage.checkedAt))
    .limit(5);
  if (last.length === 5 && last.every((r) => r.placement === "missing")) {
    await db.update(mailbox).set({ warmupEnabled: false }).where(eq(mailbox.id, boxId));
    console.error(`warmup: ${boxId} stopped, five messages in a row did not arrive`);
  }
}

/**
 * One warm-up round: first look for arrived messages in each recipient (placement, read, filed, sometimes
 * answered), then send what is due. Answers count towards the sender's quota, one per mailbox per round.
 * `anyTime` ignores the hours, the spacing and the arrival delay (tests, manual runs); quotas and the
 * reservation always apply. A failing mailbox is counted and skipped; the others go on.
 */
export async function runWarmupTick(
  options: { sender?: Sender; inspector?: Inspector; now?: Date; random?: () => number; anyTime?: boolean; signal?: AbortSignal } = {},
) {
  const { sender = smtpSender, inspector = imapInspector, now = new Date(), random = Math.random, anyTime = false, signal } = options;
  const summary = { sent: 0, replied: 0, inspected: 0, failed: 0 };
  const today = startOfDay(ZONE, now);
  const boxes = await db
    .select()
    .from(mailbox)
    .where(and(eq(mailbox.warmupEnabled, true), eq(mailbox.status, "ok")));

  async function inspect(box: MailboxRow) {
    const pending = await db
      .select({ id: warmupMessage.id, messageId: warmupMessage.messageId, subject: warmupMessage.subject, parentId: warmupMessage.parentId, fromMailboxId: warmupMessage.fromMailboxId, sentAt: warmupMessage.sentAt })
      .from(warmupMessage)
      .where(
        and(
          eq(warmupMessage.toMailboxId, box.id),
          eq(warmupMessage.status, "sent"),
          isNull(warmupMessage.placement),
          // Never what this run itself sent; outside `anyTime`, give the message time to arrive.
          anyTime ? lt(warmupMessage.sentAt, now) : lte(warmupMessage.sentAt, new Date(now.getTime() - INSPECT_AFTER_MS)),
        ),
      )
      .orderBy(warmupMessage.sentAt)
      .limit(50);
    if (pending.length === 0) return;
    const found = await inspector(box, pending.map((p) => p.messageId));
    let answered = false;
    for (const p of pending) {
      const placement = found.get(p.messageId) ?? (now.getTime() - p.sentAt.getTime() > MISSING_AFTER_MS ? "missing" : null);
      if (!placement) continue;
      // Only the run that records the placement may answer: overlapping runs never reply twice.
      const [recorded] = await db
        .update(warmupMessage)
        .set({ placement, checkedAt: now })
        .where(and(eq(warmupMessage.id, p.id), isNull(warmupMessage.placement)))
        .returning({ id: warmupMessage.id });
      if (!recorded) continue;
      summary.inspected++;
      if (placement === "missing") {
        await stopIfUnreachable(box.id);
        continue;
      }
      const partner = boxes.find((b) => b.id === p.fromMailboxId);
      if (answered || p.parentId || !partner || random() * 100 >= box.warmupReplyRate) continue;
      if ((await sentTodayFrom(box.id, today)) >= warmupQuota(box.warmupStartedAt, box.warmupDailyMax, now)) continue;
      answered = true;
      if (await sendWarmup(box, partner, sender, random, now, p)) summary.replied++;
      else summary.failed++;
    }
  }

  // Three mailboxes at a time, like reply-poll: one slow server does not hold up the rest.
  let next = 0;
  const lane = async () => {
    while (next < boxes.length && !signal?.aborted) {
      const box = boxes[next++];
      try {
        await inspect(box);
      } catch (error) {
        summary.failed++;
        console.error(`warmup: inspecting ${box.id} failed (${mapConnectionError(error)})`);
      }
    }
  };
  await Promise.all(Array.from({ length: 3 }, lane));

  const minutes = localClock(ZONE, now).minutes;
  if (signal?.aborted || (!anyTime && (minutes < WINDOW.start || minutes >= WINDOW.end))) return summary;
  const receivedToday = new Map(
    (
      await db
        .select({ id: warmupMessage.toMailboxId, total: count() })
        .from(warmupMessage)
        .where(gte(warmupMessage.sentAt, today))
        .groupBy(warmupMessage.toMailboxId)
    ).map((r) => [r.id, r.total]),
  );
  for (const box of boxes) {
    if (signal?.aborted) break;
    try {
      const partners = boxes.filter((b) => b.id !== box.id);
      if (partners.length === 0) continue;
      const quota = warmupQuota(box.warmupStartedAt, box.warmupDailyMax, now);
      const sentToday = await sentTodayFrom(box.id, today);
      if (sentToday >= quota) continue;
      // Spread what is left of today's quota over what is left of the window, with jitter.
      const gapMs = ((Math.max(5, WINDOW.end - minutes) / (quota - sentToday)) * 60_000 * (0.5 + random())) | 0;
      // Optimistic reservation on the value read at the start: of two overlapping runs only one sends.
      const unchanged = box.warmupNextAt ? eq(mailbox.warmupNextAt, box.warmupNextAt) : isNull(mailbox.warmupNextAt);
      const due = anyTime || !box.warmupNextAt || box.warmupNextAt <= now;
      if (!due) continue;
      const [reserved] = await db
        .update(mailbox)
        .set({ warmupNextAt: new Date(now.getTime() + gapMs) })
        .where(and(eq(mailbox.id, box.id), eq(mailbox.warmupEnabled, true), unchanged))
        .returning({ id: mailbox.id });
      if (!reserved) continue;
      // Another domain when there is one (mail inside a domain says little), then the least loaded today.
      const elsewhere = partners.filter((b) => domainOf(b.email) !== domainOf(box.email));
      const pool = elsewhere.length ? elsewhere : partners;
      const least = Math.min(...pool.map((b) => receivedToday.get(b.id) ?? 0));
      const candidates = pool.filter((b) => (receivedToday.get(b.id) ?? 0) === least);
      const partner = candidates[Math.floor(random() * candidates.length)] as MailboxRow;
      receivedToday.set(partner.id, least + 1);
      if (await sendWarmup(box, partner, sender, random, now, null)) summary.sent++;
      else summary.failed++;
    } catch (error) {
      summary.failed++;
      console.error(`warmup: sending from ${box.id} failed (${mapConnectionError(error)})`);
    }
  }
  return summary;
}

export type OwnershipCheck = (box: MailboxRow) => Promise<boolean>;

/**
 * Proves the mailbox's login receives mail for its address: a probe from the mailbox to itself must turn up
 * over IMAP (it is filed in the warm-up folder like any warm-up message). Warm-up only ever writes to
 * addresses that passed this.
 */
export const probeOwnAddress: OwnershipCheck = async (box) => {
  const probe = { id: randomUUID(), messageId: `<${randomUUID()}@${domainOf(box.email)}>`, subject: "MailOcean warm-up check" };
  const [credentials, dkim] = [await credentialsOf(box), await dkimFor(box)];
  await countOutside(box.id, probe.messageId);
  const outcome = await smtpSender({
    smtp: { host: box.smtpHost, port: box.smtpPort },
    imap: { host: box.imapHost, port: box.imapPort },
    credentials,
    dkim,
    copyToSent: false,
    from: { name: toDisplayName(box.displayName), address: box.email },
    to: { name: toDisplayName(box.displayName), address: box.email },
    message: { messageId: probe.messageId, subject: probe.subject, text: composeWarmup(box.displayName).text, headers: {}, inReplyTo: null },
  });
  if (!outcome.ok) {
    if (outcome.kind !== "uncertain") await uncount(probe.messageId);
    return false;
  }
  // One overall deadline: the member waits for this request.
  const until = Date.now() + PROBE_DEADLINE_MS;
  for (let attempt = 1; Date.now() < until; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, Math.min(2_000 * attempt, Math.max(0, until - Date.now()))));
    const left = until - Date.now();
    if (left <= 0) break;
    const found = await withDeadline(imapInspector(box, [probe.messageId]), left, () => {}).catch(() => new Map());
    if (found.size > 0) return true;
  }
  return false;
};

/**
 * The mailbox page's form: limits are saved at once; turning on is queued (the worker proves the address), turning
 * off is immediate. `queued` tells the page to show "starting".
 */
export async function saveWarmup(id: string, input: { enabled: boolean; dailyMax: number; replyRate: number }, now = new Date()): Promise<Result<{ queued: boolean }>> {
  const [current] = await db
    .update(mailbox)
    .set({ warmupDailyMax: input.dailyMax, warmupReplyRate: input.replyRate, updatedAt: now })
    .where(eq(mailbox.id, id))
    .returning({ enabled: mailbox.warmupEnabled, requestedAt: mailbox.warmupRequestedAt });
  if (!current) return { ok: false, error: "not_found" };
  if (!input.enabled) {
    await stopWarmup([id], now);
    return { ok: true, queued: false };
  }
  if (current.enabled) return { ok: true, queued: false };
  if (!current.requestedAt) await requestWarmup([id], now);
  return { ok: true, queued: true };
}

// ---- Queued start (feature 022): the probe takes up to a minute, so members never wait for it.

// Longer than a whole run (25 probes, five at a time) and its job expiry, so a live claim is never taken twice.
const CLAIM_STALE_MS = 15 * 60_000;

/**
 * Turns warm-up on for mailboxes in the background: the worker proves each address (`startRequestedWarmups`).
 * Mailboxes already warming up are left as they are. Returns how many were queued.
 */
export async function requestWarmup(ids: string[], now = new Date()) {
  if (!ids.length) return 0;
  const queued = await db
    .update(mailbox)
    .set({ warmupRequestedAt: now, warmupCheckingAt: null, warmupError: null, updatedAt: now })
    // A mailbox already queued keeps its request: asking again must not restart a running check.
    .where(and(inArray(mailbox.id, ids), eq(mailbox.warmupEnabled, false), isNull(mailbox.warmupRequestedAt)))
    .returning({ id: mailbox.id });
  return queued.length;
}

/** Turns warm-up off at once (and drops a queued start). Returns how many changed. */
export async function stopWarmup(ids: string[], now = new Date()) {
  if (!ids.length) return 0;
  const stopped = await db
    .update(mailbox)
    .set({ warmupEnabled: false, warmupRequestedAt: null, warmupCheckingAt: null, warmupError: null, updatedAt: now })
    .where(and(inArray(mailbox.id, ids), or(eq(mailbox.warmupEnabled, true), isNotNull(mailbox.warmupRequestedAt))))
    .returning({ id: mailbox.id });
  return stopped.length;
}

/**
 * Worker job: claims queued starts (a claim older than 5 minutes is taken again after a crash), probes five at a
 * time and switches warm-up on or records why it could not.
 */
export async function startRequestedWarmups(checkOwnership: OwnershipCheck = probeOwnAddress, now = () => new Date(), only?: string[]) {
  const claimed = await db
    .update(mailbox)
    .set({ warmupCheckingAt: now() })
    .where(
      inArray(
        mailbox.id,
        db
          .select({ id: mailbox.id })
          .from(mailbox)
          .where(
            and(
              isNotNull(mailbox.warmupRequestedAt),
              or(isNull(mailbox.warmupCheckingAt), lt(mailbox.warmupCheckingAt, new Date(now().getTime() - CLAIM_STALE_MS))),
              only && inArray(mailbox.id, only),
            ),
          )
          .orderBy(mailbox.warmupRequestedAt)
          .limit(25)
          .for("update", { skipLocked: true }),
      ),
    )
    .returning({ id: mailbox.id, requestedAt: mailbox.warmupRequestedAt });
  let started = 0;
  let next = 0;
  const lane = async () => {
    while (next < claimed.length) {
      const claim = claimed[next++];
      // Only the request this run claimed is closed: a member who stopped or re-requested meanwhile wins.
      if (!claim.requestedAt) continue;
      const same = and(eq(mailbox.id, claim.id), eq(mailbox.warmupRequestedAt, claim.requestedAt));
      const [box] = await db.select().from(mailbox).where(same);
      if (!box) continue;
      let error: string | null = null;
      if (box.status !== "ok") error = "mailbox_unavailable";
      else if (!(await checkOwnership(box).catch(() => false))) error = "warmup_unverified";
      const at = now();
      const [done] = await db
        .update(mailbox)
        .set({
          warmupRequestedAt: null,
          warmupCheckingAt: null,
          warmupError: error,
          // Turning it on restarts the ramp, as in setWarmup.
          ...(!error && { warmupEnabled: true, warmupStartedAt: at, warmupNextAt: null, updatedAt: at }),
        })
        .where(and(same, eq(mailbox.warmupEnabled, false)))
        .returning({ id: mailbox.id });
      if (done && !error) started++;
    }
  };
  await Promise.all(Array.from({ length: 5 }, lane));
  return { claimed: claimed.length, started };
}

/** Warm-up settings and health of one mailbox: today's progress and where its messages landed in 7 days. */
export async function warmupStatus(id: string, now = new Date()) {
  const [box] = await db
    .select({
      enabled: mailbox.warmupEnabled,
      startedAt: mailbox.warmupStartedAt,
      dailyMax: mailbox.warmupDailyMax,
      replyRate: mailbox.warmupReplyRate,
      starting: sql<boolean>`${mailbox.warmupRequestedAt} is not null`,
      error: mailbox.warmupError,
    })
    .from(mailbox)
    .where(eq(mailbox.id, id));
  if (!box) return null;
  const today = startOfDay(ZONE, now);
  const week = new Date(now.getTime() - 7 * DAY_MS);
  const [[sent], placements, [pool]] = await Promise.all([
    db
      .select({ total: count() })
      .from(warmupMessage)
      .where(and(eq(warmupMessage.fromMailboxId, id), eq(warmupMessage.status, "sent"), gte(warmupMessage.sentAt, today))),
    db
      .select({ placement: warmupMessage.placement, total: count() })
      .from(warmupMessage)
      .where(and(eq(warmupMessage.fromMailboxId, id), gte(warmupMessage.sentAt, week)))
      .groupBy(warmupMessage.placement),
    db
      .select({ total: count() })
      .from(mailbox)
      .where(and(eq(mailbox.warmupEnabled, true), eq(mailbox.status, "ok"))),
  ]);
  const by = (p: string) => placements.find((r) => r.placement === p)?.total ?? 0;
  return {
    ...box,
    day: warmupDay(box.startedAt, now) + 1,
    quota: box.enabled ? warmupQuota(box.startedAt, box.dailyMax, now) : 0,
    sentToday: sent.total,
    inbox: by("inbox"),
    spam: by("spam"),
    missing: by("missing"),
    pool: pool.total,
  };
}
