import { and, desc, eq, isNotNull, isNull, min, ne, sql } from "drizzle-orm";
import { type AbstractIntlMessages, createTranslator } from "next-intl";
import { type AutoPause, brand, brandSender, campaign, goneMessage, mailbox, sentMessage, UNCONFIRMED, user } from "@/db/schema";
import { db } from "@/lib/db";
import { sendSystemMail, smtpWaits } from "@/lib/system-mail";
import { startOfDay } from "@/lib/time";
import en from "../../messages/en.json";
import pl from "../../messages/pl.json";

// Feature 025: the sending guard (bounce limits that pause mailboxes and campaigns) and the ramp of new mailboxes.

/**
 * A hard bounce: refused with a 5xx at send time, or a bounce report with a permanent status within 48 h of the send
 * (unknown or late ones may be forged by the recipient).
 */
export const HARD = sql.raw(
  `((s.status = 'failed' and s.error like 'smtp_5%') or exists (select 1 from reply r where r.sent_message_id = s.id and r.kind = 'bounce' and r.body = 'Delivery status: permanent' and r.received_at <= s.sent_at + interval '48 hours'))`,
);
/** Sends that reached a receiver or were refused for good; other failures (logins, timeouts) say nothing about lists. */
const COUNTED = sql.raw(`(s.status = 'sent' or (s.status = 'failed' and s.error like 'smtp_5%'))`);

export const MAILBOX_GUARD = { window: 50, minimum: 20, rate: 0.05, streak: 3 };
export const CAMPAIGN_GUARD = { window: 100, minimum: 50, rate: 0.05 };

/** What the guard can stop. */
type Kind = "mailbox" | "campaign" | "sender";
const TABLES = { mailbox, campaign, sender: brandSender };
type Target = { id: string; label: string; ownerId: string | null };

/**
 * Whether each of the newest counted sends bounced for good, newest first, since the guard was last reset by a resume.
 * Anybody can write a bounce report for a message they got, and one person may have got several: the reports about one
 * contact count once. Several dead addresses of one company count each. A refusal at send time always counts.
 */
async function recent(column: "mailbox_id" | "campaign_id", id: string, limit: number) {
  const owner = column === "mailbox_id" ? sql.raw(`(select guard_since from mailbox where id = s.mailbox_id)`) : sql.raw(`(select guard_since from campaign where id = s.campaign_id)`);
  const result = await db.execute(
    sql`select ${HARD} as hard, s.status = 'failed' as refused, s.contact_id as contact from ${sentMessage} s where s.${sql.raw(column)} = ${id} and ${COUNTED} and s.sent_at > coalesce(${owner}, '-infinity') order by s.sent_at desc limit ${limit}`,
  );
  const reported = new Set<string>();
  return (result.rows as { hard: boolean; refused: boolean; contact: string }[]).map(({ hard, refused, contact }) => hard && (refused || (!reported.has(contact) && Boolean(reported.add(contact)))));
}

/** Decides from the newest sends first: a rate over the window, or (mailboxes only) a streak of hard bounces. */
export function verdict(hard: boolean[], rule: { minimum: number; rate: number; streak?: number }): Omit<AutoPause, "at"> | null {
  const bounced = hard.filter(Boolean).length;
  if (rule.streak && hard.length >= rule.streak && hard.slice(0, rule.streak).every(Boolean)) return { reason: "streak", sent: hard.length, bounced };
  if (hard.length >= rule.minimum && bounced / hard.length > rule.rate) return { reason: "rate", sent: hard.length, bounced };
  return null;
}

/**
 * Runs after every hard bounce (at send time or from a report): pauses the mailbox and the campaign when their newest
 * sends cross the limits, and tells the member who added them. A paused one is left alone.
 */
export async function guardAfterBounce(target: { mailboxId: string | null; campaignId: string | null }) {
  const now = new Date();
  if (target.mailboxId) {
    const found = verdict(await recent("mailbox_id", target.mailboxId, MAILBOX_GUARD.window), MAILBOX_GUARD);
    if (found) {
      const pause: AutoPause = { at: now.toISOString(), ...found };
      const [paused] = await db
        .update(mailbox)
        .set({ paused: true, pausedAt: now, autoPause: pause, updatedAt: now })
        .where(and(eq(mailbox.id, target.mailboxId), eq(mailbox.paused, false)))
        .returning({ id: mailbox.id, label: mailbox.email, ownerId: mailbox.createdById });
      if (paused) await notify("mailbox", paused, pause);
    }
  }
  if (target.campaignId) {
    const found = verdict(await recent("campaign_id", target.campaignId, CAMPAIGN_GUARD.window), CAMPAIGN_GUARD);
    if (found) {
      const pause: AutoPause = { at: now.toISOString(), ...found };
      const [paused] = await db
        .update(campaign)
        .set({ status: "paused", pausedAt: now, autoPause: pause, updatedAt: now })
        .where(and(eq(campaign.id, target.campaignId), eq(campaign.status, "active")))
        .returning({ id: campaign.id, label: campaign.name, ownerId: campaign.createdById });
      if (paused) await notify("campaign", paused, pause);
    }
  }
}

/** Messages in a row that a server took without a word before the mailbox stops: each of them uses up a recipient. */
const SILENT_STREAK = 3;

/** Runs after every send that got no answer: a mailbox whose newest sends all went like that is paused until a member looks. */
export async function guardAfterSilence(mailboxId: string) {
  const newest = await db
    .select({ error: sentMessage.error })
    .from(sentMessage)
    .innerJoin(mailbox, eq(mailbox.id, sentMessage.mailboxId))
    .where(and(eq(sentMessage.mailboxId, mailboxId), ne(sentMessage.status, "sending"), sql`${sentMessage.sentAt} > coalesce(${mailbox.guardSince}, '-infinity')`))
    .orderBy(desc(sentMessage.sentAt))
    .limit(SILENT_STREAK);
  if (newest.length < SILENT_STREAK || newest.some((sent) => sent.error !== UNCONFIRMED)) return;
  const now = new Date();
  const pause: AutoPause = { at: now.toISOString(), reason: "silent", sent: newest.length, bounced: 0 };
  const [paused] = await db
    .update(mailbox)
    .set({ paused: true, pausedAt: now, autoPause: pause, updatedAt: now })
    .where(and(eq(mailbox.id, mailboxId), eq(mailbox.paused, false)))
    .returning({ id: mailbox.id, label: mailbox.email, ownerId: mailbox.createdById });
  if (paused) await notify("mailbox", paused, pause);
}

const WAIT_MS = 24 * 3_600_000;

/** Runs with every send tick: notices that waited for the system mail server to be confirmed go out. After a day they are no news. */
export async function sendWaitingNotices() {
  const waiting = (await autoPaused()).filter((p) => p.pause.unsent);
  if (!waiting.length || (await smtpWaits())) return;
  for (const { kind, id, label, ownerId, href, pause: { at, reason, sent, bounced } } of waiting) {
    const pause: AutoPause = { at, reason, sent, bounced };
    const table = TABLES[kind];
    const [mine] = await db.update(table).set({ autoPause: pause }).where(and(eq(table.id, id), sql`${table.autoPause}->>'unsent' = 'true'`)).returning({ id: table.id });
    if (mine && Date.now() - Date.parse(pause.at) < WAIT_MS) await notify(kind, { id, label, ownerId, href }, pause);
  }
}

/** A mail to the member who added the mailbox or campaign or chose the sender, in their language; best effort (the banner stays anyway). `warning`: nothing was paused. */
export async function notify(kind: Kind, target: Target & { href?: string }, pause: AutoPause, warning = false) {
  try {
    if (!target.ownerId) return;
    const [owner] = await db.select({ email: user.email, locale: user.locale }).from(user).where(and(eq(user.id, target.ownerId), isNull(user.deactivatedAt)));
    if (!owner) return;
    const locale = owner.locale === "en" ? "en" : "pl";
    // Untyped messages: the JSON types are too deep for the checker here (the guard test renders every key).
    const translate = createTranslator({ locale, messages: (locale === "en" ? en : pl) as AbstractIntlMessages });
    const t = (key: string, values?: Record<string, string | number>) => translate(`guard.mail.${key}` as never, values as never);
    const url = new URL(target.href ?? `/${kind === "mailbox" ? "mailboxes" : "campaigns"}/${target.id}`, process.env.BETTER_AUTH_URL).href;
    const values = { name: target.label, sent: pause.sent, bounced: pause.bounced };
    const why = t(kind === "sender" && pause.reason === "rate" ? "senderRate" : pause.reason, values);
    const text = pause.reason === "silent" ? "silentMailbox" : warning ? "senderWarning" : kind;
    const next = t(pause.reason === "silent" ? "silentNext" : warning ? "senderWarningNext" : kind === "sender" ? "senderNext" : "next");
    const failure = await sendSystemMail({
      to: owner.email,
      subject: t(`${text}.subject`, values),
      text: `${t(`${text}.body`, values)}\n\n${why}\n\n${next}\n${url}`,
      html: { preheader: why, heading: t(`${text}.subject`, values), paragraphs: [t(`${text}.body`, values), why, next], button: { label: t("open"), url }, footer: t("footer") },
    });
    if (failure === "not_configured") return;
    if (failure === "unconfirmed") {
      const table = TABLES[kind];
      // Not when somebody resumed it meanwhile.
      await db.update(table).set({ autoPause: { ...pause, unsent: true } }).where(and(eq(table.id, target.id), sql`${table.autoPause}->>'at' = ${pause.at}`));
    } else if (failure) console.error(`guard: notice not sent (${failure})`);
  } catch {
    console.error("guard: notice not sent (internal error)");
  }
}

/** What is paused by the guard right now, for the banner every page shows. */
export async function autoPaused(): Promise<(Target & { kind: Kind; href: string; pause: AutoPause })[]> {
  const [boxes, campaigns, senders] = await Promise.all([
    db.select({ id: mailbox.id, label: mailbox.email, ownerId: mailbox.createdById, pause: mailbox.autoPause }).from(mailbox).where(and(eq(mailbox.paused, true), isNotNull(mailbox.autoPause))),
    db.select({ id: campaign.id, label: campaign.name, ownerId: campaign.createdById, pause: campaign.autoPause }).from(campaign).where(and(eq(campaign.status, "paused"), isNotNull(campaign.autoPause))),
    db.select({ id: brandSender.id, brandId: brand.id, label: brandSender.fromEmail, ownerId: brandSender.chosenById, pause: brandSender.autoPause }).from(brandSender).innerJoin(brand, eq(brand.id, brandSender.brandId)).where(isNotNull(brandSender.autoPause)),
  ]);
  return [
    ...boxes.map((b) => ({ kind: "mailbox" as const, href: `/mailboxes/${b.id}`, ...b, pause: b.pause as AutoPause })),
    ...campaigns.map((c) => ({ kind: "campaign" as const, href: `/campaigns/${c.id}`, ...c, pause: c.pause as AutoPause })),
    ...senders.map(({ brandId, ...s }) => ({ kind: "sender" as const, href: `/marketing/brands/${brandId}`, ...s, pause: s.pause as AutoPause })),
  ];
}

// ---- Ramp of new mailboxes

const RAMP_ZONE = "Europe/Warsaw";
export const RAMP = { start: 10, warmStart: 20, step: 5, warmedDays: 14 };

/**
 * Today's sending limit of a mailbox: from its first campaign send it starts at 10 a day (20 after at least 14 days of
 * warm-up) and adds 5 a day, up to its own daily limit. Days count in Warsaw, like the limit itself.
 */
export async function rampedLimit(box: { id: string; dailyLimit: number; warmupStartedAt: Date | null }, at: Date) {
  return rampFor(box, (await firstSends(box.id)).get(box.id) ?? null, at);
}

/** First campaign send of every mailbox that has sent (or of one), for lists that show each ramp. */
export async function firstSends(boxId?: string) {
  const first = new Map<string, Date>();
  // Also to contacts deleted since: a deletion does not start the ramp again. Tests (no address) do not begin it.
  for (const table of [sentMessage, goneMessage]) {
    const rows = await db.select({ id: table.mailboxId, at: min(table.sentAt) }).from(table).where(and(boxId ? eq(table.mailboxId, boxId) : isNotNull(table.mailboxId), table === goneMessage ? ne(goneMessage.emailHash, "") : undefined)).groupBy(table.mailboxId);
    for (const { id, at } of rows) if (id && at && !(first.get(id) && (first.get(id) as Date) <= new Date(at))) first.set(id, new Date(at));
  }
  return first;
}

export function rampFor(box: { dailyLimit: number; warmupStartedAt: Date | null }, firstSend: Date | null, at: Date) {
  const began = firstSend ?? at;
  const warmed = box.warmupStartedAt !== null && began.getTime() - box.warmupStartedAt.getTime() >= RAMP.warmedDays * 86_400_000;
  const days = Math.max(0, Math.round((startOfDay(RAMP_ZONE, at).getTime() - startOfDay(RAMP_ZONE, began).getTime()) / 86_400_000));
  const limit = Math.min(box.dailyLimit, (warmed ? RAMP.warmStart : RAMP.start) + RAMP.step * days);
  return { limit, day: days + 1, ramping: limit < box.dailyLimit };
}
