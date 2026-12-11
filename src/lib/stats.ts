import { and, asc, eq, gte, inArray, isNull, sql, type SQL } from "drizzle-orm";
import { campaign, campaignStep, campaignVariant, mailbox, reply, sentMessage, suppression } from "@/db/schema";
import { db } from "@/lib/db";
import { LEAD_CATEGORIES } from "@/lib/replies";
import { startOfDay } from "@/lib/time";

// The zone of mailbox day limits (sending.ts): a "day" means the same everywhere in the app.
const ZONE = "Europe/Warsaw";
export const PERIODS = [7, 30, 90] as const;
export type Period = (typeof PERIODS)[number];

const n = (expression: SQL) => sql<number>`${expression}`.mapWith(Number);
const sent = n(sql`count(*) filter (where ${sentMessage.status} = 'sent')`);
const contacted = n(sql`count(*) filter (where ${sentMessage.status} = 'sent' and ${sentMessage.stepIndex} = 0)`);
const rejected = n(sql`count(*) filter (where ${sentMessage.status} = 'failed' and ${sentMessage.error} = 'bounce')`);
const positiveList = sql.join(
  LEAD_CATEGORIES.map((c) => sql`${c}`),
  sql`, `,
);
const replied = n(sql`count(distinct ${reply.contactId}) filter (where ${reply.kind} = 'reply')`);
const positive = n(sql`count(distinct ${reply.contactId}) filter (where ${reply.kind} = 'reply' and ${reply.category} in (${positiveList}))`);
const reports = n(sql`count(*) filter (where ${reply.kind} = 'bounce')`);
const day = (column: SQL | typeof sentMessage.sentAt | typeof reply.receivedAt) => sql<string>`to_char((${column} at time zone 'UTC') at time zone ${ZONE}, 'YYYY-MM-DD')`;

/** First day of the period (local midnight) and the list of its days, oldest first. */
export function periodDays(days: Period, now: Date) {
  const from = startOfDay(ZONE, new Date(now.getTime() - (days - 1) * 86_400_000));
  const labels = Array.from({ length: days }, (_, i) =>
    new Intl.DateTimeFormat("en-CA", { timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(from.getTime() + i * 86_400_000 + 12 * 3_600_000)),
  );
  return { from, labels };
}

export type Totals = { sent: number; contacted: number; replied: number; positive: number; bounced: number };

/** Everything the dashboard shows for a period, optionally for one campaign. Counts only, no contact data. */
export async function dashboard(days: Period, campaignId: string | null, now = new Date()) {
  const { from, labels } = periodDays(days, now);
  const sentWhere = and(gte(sentMessage.sentAt, from), campaignId ? eq(sentMessage.campaignId, campaignId) : undefined);
  const replyWhere = and(gte(reply.receivedAt, from), campaignId ? eq(reply.campaignId, campaignId) : undefined);

  // One query at a time: a dashboard load must not take the whole connection pool.
  const sentTotals = await db.select({ sent, contacted, rejected }).from(sentMessage).where(sentWhere);
  const replyTotals = await db.select({ replied, positive, reports }).from(reply).where(replyWhere);
  const categories = await db
    .select({ category: reply.category, total: n(sql`count(distinct ${reply.contactId})`) })
    .from(reply)
    .where(and(replyWhere, eq(reply.kind, "reply")))
    .groupBy(reply.category);
  const sentDays = await db.select({ day: day(sentMessage.sentAt), sent }).from(sentMessage).where(sentWhere).groupBy(sql`1`);
  const replyDays = await db.select({ day: day(reply.receivedAt), replied }).from(reply).where(replyWhere).groupBy(sql`1`);
  const sentByCampaign = await db.select({ id: sentMessage.campaignId, sent, contacted, rejected }).from(sentMessage).where(sentWhere).groupBy(sentMessage.campaignId);
  const replyByCampaign = await db.select({ id: reply.campaignId, replied, positive, reports }).from(reply).where(replyWhere).groupBy(reply.campaignId);
  const sentByMailbox = await db.select({ id: sentMessage.mailboxId, sent, rejected }).from(sentMessage).where(sentWhere).groupBy(sentMessage.mailboxId);
  const replyByMailbox = await db.select({ id: reply.mailboxId, replied, reports }).from(reply).where(replyWhere).groupBy(reply.mailboxId);
  // Opt-outs are not tied to a campaign (one link blocks the address everywhere).
  const unsubscribed = campaignId
    ? null
    : (
        await db
          .select({ total: n(sql`count(*)`) })
          .from(suppression)
          .where(and(eq(suppression.kind, "email"), isNull(suppression.createdById), gte(suppression.createdAt, from)))
      )[0].total;

  const s = sentTotals[0];
  const r = replyTotals[0];
  const totals: Totals = { sent: s.sent, contacted: s.contacted, replied: r.replied, positive: r.positive, bounced: s.rejected + r.reports };

  const sentOn = new Map(sentDays.map((d) => [d.day, d.sent]));
  const repliedOn = new Map(replyDays.map((d) => [d.day, d.replied]));
  const series = labels.map((label) => ({ day: label, sent: sentOn.get(label) ?? 0, replied: repliedOn.get(label) ?? 0 }));

  const campaignIds = [...new Set([...sentByCampaign.map((c) => c.id), ...replyByCampaign.flatMap((c) => (c.id ? [c.id] : []))])];
  const names = campaignIds.length ? await db.select({ id: campaign.id, name: campaign.name }).from(campaign).where(inArray(campaign.id, campaignIds)) : [];
  const campaigns = names
    .map((c) => {
      const out = sentByCampaign.find((x) => x.id === c.id);
      const back = replyByCampaign.find((x) => x.id === c.id);
      return {
        id: c.id,
        name: c.name,
        sent: out?.sent ?? 0,
        contacted: out?.contacted ?? 0,
        replied: back?.replied ?? 0,
        positive: back?.positive ?? 0,
        bounced: (out?.rejected ?? 0) + (back?.reports ?? 0),
      };
    })
    .sort((a, b) => b.sent - a.sent || a.name.localeCompare(b.name));

  const mailboxIds = [...new Set([...sentByMailbox, ...replyByMailbox].flatMap((m) => (m.id ? [m.id] : [])))];
  const boxes = mailboxIds.length ? await db.select({ id: mailbox.id, email: mailbox.email }).from(mailbox).where(inArray(mailbox.id, mailboxIds)) : [];
  const mailboxes = boxes
    .map((m) => {
      const out = sentByMailbox.find((x) => x.id === m.id);
      const back = replyByMailbox.find((x) => x.id === m.id);
      return { id: m.id, email: m.email, sent: out?.sent ?? 0, replied: back?.replied ?? 0, bounced: (out?.rejected ?? 0) + (back?.reports ?? 0) };
    })
    .sort((a, b) => b.sent - a.sent || a.email.localeCompare(b.email));

  return {
    totals,
    unsubscribed,
    categories: categories.map((c) => ({ category: c.category, total: c.total })).sort((a, b) => b.total - a.total),
    series,
    campaigns,
    mailboxes,
  };
}

/**
 * Lifetime results per step and variant. A contact's first reply counts for the message it answered or,
 * without a thread match, the last message sent to them before it.
 */
export async function variantStats(campaignId: string) {
  const variants = await db
    .select({ id: campaignVariant.id, step: campaignStep.position, position: campaignVariant.position })
    .from(campaignVariant)
    .innerJoin(campaignStep, eq(campaignStep.id, campaignVariant.stepId))
    .where(eq(campaignStep.campaignId, campaignId))
    .orderBy(asc(campaignStep.position), asc(campaignVariant.position));
  const sentRows = await db
    .select({ id: sentMessage.variantId, sent })
    .from(sentMessage)
    .where(eq(sentMessage.campaignId, campaignId))
    .groupBy(sentMessage.variantId);
  const replyRows = await db.execute<{ variant_id: string | null; replied: number }>(sql`
    with first_reply as (
      select distinct on (r.contact_id) r.contact_id,
        coalesce(r.sent_message_id, (
          select s.id from sent_message s
          where s.campaign_contact_id = r.campaign_contact_id and s.status = 'sent' and s.sent_at <= r.received_at
          order by s.sent_at desc limit 1
        )) as sent_id
      from reply r
      where r.campaign_id = ${campaignId} and r.kind = 'reply'
      order by r.contact_id, r.received_at
    )
    select s.variant_id, count(*)::int as replied from first_reply f join sent_message s on s.id = f.sent_id group by s.variant_id
  `);
  const repliedBy = new Map(replyRows.rows.map((r) => [r.variant_id, Number(r.replied)]));
  const sentBy = new Map(sentRows.map((r) => [r.id, r.sent]));
  return variants.map((v) => ({ ...v, sent: sentBy.get(v.id) ?? 0, replied: repliedBy.get(v.id) ?? 0 }));
}
