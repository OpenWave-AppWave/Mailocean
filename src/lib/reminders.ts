import { and, eq, gt, type SQL, sql } from "drizzle-orm";
import { campaign, campaignContact, contact, mailbox, sentMessage } from "@/db/schema";
import { db } from "@/lib/db";
import { FREE_MAIL_DOMAINS } from "@/lib/reply-parse";
import type { Result } from "@/lib/team";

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
const domain = sql`split_part("contact"."email", '@', 2)`;
const stopsCompany = sql`("campaign"."stop_on_company_reply" and ${domain} not in ${[...FREE_MAIL_DOMAINS]})`;
const colleagues = (at: Date) => sql`select s.campaign_id, split_part(p.email, '@', 2) as domain, m.id, m.email, s.mailbox_email from ${contact} p, ${unreadSends(at)} and p.id = s.contact_id and s.sent_at > ${moment(at, ELSEWHERE_MS)}`;

/**
 * A reminder that has to wait, in a query over campaign_contact, campaign and contact: the person may have said "no"
 * already. An answer stops them in every campaign, and with the campaign's option their colleagues too (`stopForReply`),
 * so the mailboxes that wrote to those count as well. Separate lookups: one with "or" could not use the indexes.
 */
export const reminderWaits = (at: Date): SQL => sql`("campaign_contact"."next_step" > 0 and (
  exists (select 1 from ${unreadSends(at)} and s.campaign_contact_id = "campaign_contact"."id")
  or exists (select 1 from ${unreadSends(at)} and s.contact_id = "campaign_contact"."contact_id" and s.sent_at > ${moment(at, ELSEWHERE_MS)})
  or (${stopsCompany} and ("campaign_contact"."campaign_id", ${domain}) in (select campaign_id, domain from (${colleagues(at)}) c))))`;

/** For the campaign's page: how many due reminders wait, and for which mailboxes. `id` is null for a removed one. */
export async function waitingReminders(campaignId: string, at = new Date()) {
  const { rows } = await db.execute<{ total: number; id: string | null; email: string | null; since: string | null; partly: boolean | null; junk: boolean | null }>(sql`
    with due as materialized (
      select "campaign_contact"."id", "campaign_contact"."contact_id", "campaign_contact"."campaign_id", case when ${stopsCompany} then ${domain} end as domain
      from ${campaignContact} join ${campaign} on "campaign"."id" = "campaign_contact"."campaign_id" join ${contact} on "contact"."id" = "campaign_contact"."contact_id"
      where "campaign_contact"."campaign_id" = ${campaignId} and "campaign"."status" = 'active' and "campaign_contact"."status" = 'active' and "campaign_contact"."next_step" > 0 and "campaign_contact"."next_send_at" <= ${moment(at, 0)}
    ), held as materialized (
      select due.id as waiting, m.id, coalesce(m.email, s.mailbox_email) as email from due, ${unreadSends(at)} and s.campaign_contact_id = due.id
      union select due.id, m.id, coalesce(m.email, s.mailbox_email) from due, ${unreadSends(at)} and s.contact_id = due.contact_id and s.sent_at > ${moment(at, ELSEWHERE_MS)}
      union select due.id, c.id, coalesce(c.email, c.mailbox_email) from due join (${colleagues(at)}) c on c.campaign_id = due.campaign_id and c.domain = due.domain
    )
    select distinct (select count(distinct waiting)::int from held) as total, held.id, held.email, to_char(b.replies_checked_at, 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as since,
      b.status = 'ok' and b.replies_read_at is null and b.replies_failures = 0 as partly, b.status = 'ok' and b.replies_failures = 0 and b.junk_failed_since is not null and b.junk_uid_validity is not null as junk
    from held left join ${mailbox} b on b.id = held.id order by held.email`);
  return rows.length ? { total: rows[0].total, mailboxes: rows.map(({ id, email, since, partly, junk }) => ({ id, email, since: since ? new Date(since) : null, partly: Boolean(partly) && !junk, junk: Boolean(junk) })) } : null;
}

/** Conversations begun from a mailbox that was removed: nobody will know who answered, unless it is connected again. */
const ofRemovedMailbox = (campaignId: string) =>
  and(
    eq(campaignContact.campaignId, campaignId),
    eq(campaignContact.status, "active"),
    gt(campaignContact.nextStep, 0),
    sql`exists (select 1 from ${sentMessage} s where s.campaign_contact_id = "campaign_contact"."id" and s.status <> 'failed' and s.mailbox_id is null)`,
  );
export const removedMailboxConversations = (campaignId: string) => db.$count(campaignContact, ofRemovedMailbox(campaignId));

/** Ends them without reminders; refused when they are not as many as the member was asked about. */
export const endRemovedMailboxConversations = (campaignId: string, seen: number) =>
  db
    .transaction(async (tx): Promise<Result> => {
      const ended = await tx.update(campaignContact).set({ status: "stopped", stopReason: "mailbox_removed" }).where(ofRemovedMailbox(campaignId)).returning({ id: campaignContact.id });
      if (ended.length !== seen) throw new ChangedMeanwhile();
      return { ok: true };
    })
    .catch((error: unknown): Result => {
      if (error instanceof ChangedMeanwhile) return { ok: false, error: "changed_meanwhile" };
      throw error;
    });
class ChangedMeanwhile extends Error {}
