import { type SQL, sql } from "drizzle-orm";
import type { DraftExample } from "@/lib/ai-draft";
import { db } from "@/lib/db";
import { LEAD_CATEGORIES } from "@/lib/replies";

/** Fewer sends say nothing about a variant's reply rate. */
export const MIN_EXAMPLE_SENDS = 30;

/**
 * The best variants of other campaigns, as style examples for AI drafts: at least 30 sends, ranked by replies
 * per send with positive replies (interested, meeting, question) counting three times. Each contact's first
 * reply counts once, for the message it answered (as in `variantStats`). Only the last 180 days: recent copy, bounded scan.
 */
export async function bestVariants(excludeCampaignId: string, limit = 3): Promise<DraftExample[]> {
  const positive = sql.join(
    LEAD_CATEGORIES.map((c) => sql`${c}`),
    sql`, `,
  );
  const query: SQL = sql`
    with sent as (
      select s.variant_id, count(*)::int as sent from sent_message s
      where s.status = 'sent' and s.variant_id is not null and s.campaign_id <> ${excludeCampaignId} and s.sent_at > now() - interval '180 days'
      group by 1 having count(*) >= ${MIN_EXAMPLE_SENDS}
    ), first_reply as (
      select distinct on (r.campaign_contact_id) r.category,
        coalesce(r.sent_message_id, (
          select s.id from sent_message s
          where s.campaign_contact_id = r.campaign_contact_id and s.status = 'sent' and s.sent_at <= r.received_at
          order by s.sent_at desc limit 1
        )) as sent_id
      from reply r
      where r.kind = 'reply' and r.campaign_contact_id is not null and r.campaign_id <> ${excludeCampaignId} and r.received_at > now() - interval '180 days'
      order by r.campaign_contact_id, r.received_at
    ), replies as (
      select s.variant_id, count(*)::int as replied, (count(*) filter (where f.category in (${positive})))::int as positive
      from first_reply f join sent_message s on s.id = f.sent_id group by 1
    )
    select v.subject, v.body, st.position, sent.sent, r.replied, r.positive
    from sent
    join replies r on r.variant_id = sent.variant_id
    join campaign_variant v on v.id = sent.variant_id
    join campaign_step st on st.id = v.step_id
    where v.body <> ''
    order by (2 * r.positive + r.replied)::float / sent.sent desc, sent.sent desc
    limit ${limit}`;
  const rows = (await db.execute<{ subject: string; body: string; position: number; sent: number; replied: number; positive: number }>(query)).rows;
  const rate = (n: number, of: number) => Math.round((n / of) * 1000) / 10;
  return rows.map((r) => ({ step: r.position + 1, subject: r.subject, body: r.body, replyRate: rate(r.replied, r.sent), positiveRate: rate(r.positive, r.sent) }));
}
