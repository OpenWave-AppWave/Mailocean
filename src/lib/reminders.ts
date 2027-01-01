import { type SQL, sql } from "drizzle-orm";
import { campaign, campaignContact, contact, mailbox, sentMessage } from "@/db/schema";
import { db } from "@/lib/db";
import { FREE_MAIL_DOMAINS } from "@/lib/reply-parse";

/** Six polls: one that is late or slow does not hold anything up. */
const READ_WITHIN_MS = 30 * 60_000;
/** How long an answer to another campaign, or from a colleague, is waited for in a mailbox that cannot be read. */
const ELSEWHERE_MS = 30 * 86_400_000;

const moment = (at: Date, ago: number) => sql`${new Date(at.getTime() - ago).toISOString()}::timestamp`;

/**
 * Messages whose answers are not known: their mailbox was removed, does not work, or was not read to the end lately, and
 * since it works again. `s` is the message, `m` its mailbox.
 */
const unreadSends = (at: Date) => sql`${sentMessage} s left join ${mailbox} m on m.id = s.mailbox_id
  where s.status <> 'failed' and (m.id is null or m.status <> 'ok' or m.replies_read_at is null or m.replies_read_at < greatest(m.up_since, ${moment(at, READ_WITHIN_MS)}))`;

/**
 * A reminder that has to wait, in a query over campaign_contact, campaign and contact: the person may have said "no"
 * already. An answer stops them in every campaign, and with the campaign's option their colleagues too (`stopForReply`),
 * so the mailboxes that wrote to those count as well.
 */
export const reminderWaits = (at: Date): SQL => sql`("campaign_contact"."next_step" > 0 and (
  "campaign_contact"."id" in (select s.campaign_contact_id from ${unreadSends(at)})
  or "campaign_contact"."contact_id" in (select s.contact_id from ${unreadSends(at)} and s.sent_at > ${moment(at, ELSEWHERE_MS)})
  or ("campaign"."stop_on_company_reply" and split_part("contact"."email", '@', 2) not in ${[...FREE_MAIL_DOMAINS]}
    and ("campaign_contact"."campaign_id", split_part("contact"."email", '@', 2)) in (
      select s.campaign_id, (select split_part(p.email, '@', 2) from ${contact} p where p.id = s.contact_id) from ${unreadSends(at)} and s.sent_at > ${moment(at, ELSEWHERE_MS)}))))`;

/** For the campaign's page: how many due reminders wait, and for which mailboxes. `id` is null for a removed one. */
export async function waitingReminders(campaignId: string, at = new Date()) {
  const waiting = sql`from ${campaignContact} join ${campaign} on "campaign"."id" = "campaign_contact"."campaign_id" join ${contact} on "contact"."id" = "campaign_contact"."contact_id"
    where "campaign_contact"."campaign_id" = ${campaignId} and "campaign"."status" = 'active' and "campaign_contact"."status" = 'active' and "campaign_contact"."next_send_at" <= ${moment(at, 0)} and ${reminderWaits(at)}`;
  const { rows: [{ total }] } = await db.execute<{ total: number }>(sql`select count(*)::int as total ${waiting}`);
  if (!total) return null;
  const { rows: mailboxes } = await db.execute<{ id: string | null; email: string | null; since: string | null }>(sql`
    select distinct m.id, coalesce(m.email, s.mailbox_email) as email, to_char(m.replies_checked_at, 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as since
    from ${unreadSends(at)} and ((s.campaign_id = ${campaignId} and (select stop_on_company_reply from ${campaign} where id = ${campaignId})) or s.contact_id in (select "campaign_contact"."contact_id" ${waiting})) order by 2`);
  return { total, mailboxes: mailboxes.map((m) => ({ ...m, since: m.since ? new Date(m.since) : null })) };
}
