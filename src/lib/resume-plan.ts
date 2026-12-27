import { and, count, countDistinct, eq, inArray, isNotNull, isNull, min, notExists, or, sql } from "drizzle-orm";
import { brand, brandSender, campaign, campaignContact, campaignMailbox, contact, mailbox, type MailStream, newsletter, outgoingMail } from "@/db/schema";
import { audienceWhere } from "@/lib/campaigns";
import { blockedSql, coldSql } from "@/lib/contacts";
import { db, type Seen } from "@/lib/db";
import { inTalksSql } from "@/lib/deals";
import { contactTimeZone, nextWindowOpen } from "@/lib/time-zones";

export type Paused = { kind: "campaign" | "newsletter" | "brand"; id: string } | { kind: "mailboxes"; ids: string[] } | { kind: "sender"; id: string; stream: MailStream };
/** What a resume sets going: how many people wait, when the first message can leave (null: at once), and the pauses it ends. */
export type ResumePlan = { people: number; from: Date | null; seen: Seen[] };

const later = (at: Date | null, now: Date) => (at && at > now ? at : null);

/** The window counts where each person lives (`contactTimeZone`), so people are read by what decides that. */
const place = { timezone: sql<string | null>`${contact.customFields}->>'timezone'`, country: sql<string | null>`${contact.customFields}->>'country'`, state: sql<string | null>`${contact.customFields}->>'state'` };
const byPlace = [place.timezone, place.country, place.state];
type Group = { people: number; first: Date | null; timezone: string | null; country: string | null; state: string | null };
const opens = (window: Pick<typeof campaign.$inferSelect, "timeZone" | "sendDays" | "windowStart" | "windowEnd">, group: Group, now: Date) => {
  const fields = Object.fromEntries(Object.entries({ timezone: group.timezone, country: group.country, state: group.state }).filter((e): e is [string, string] => e[1] !== null));
  return nextWindowOpen(window, contactTimeZone(fields)?.zone ?? window.timeZone, later(group.first, now) ?? now).getTime();
};
const earliest = (times: number[], now: Date) => (times.length ? later(new Date(Math.min(...times)), now) : null);

/** For the question before a resume; null when there is nothing to resume any more. */
export async function resumePlan(what: Paused, now = new Date()): Promise<ResumePlan | null> {
  if (what.kind === "campaign") {
    const [row] = await db.select().from(campaign).where(and(eq(campaign.id, what.id), eq(campaign.status, "paused")));
    if (!row) return null;
    const enrolled = db.select({ one: sql`1` }).from(campaignContact).where(and(eq(campaignContact.campaignId, row.id), eq(campaignContact.contactId, contact.id)));
    const groups: Group[] = (
      await Promise.all([
        db
          .select({ ...place, people: count(), first: min(campaignContact.nextSendAt) })
          .from(campaignContact)
          .innerJoin(contact, eq(contact.id, campaignContact.contactId))
          .where(and(eq(campaignContact.campaignId, row.id), eq(campaignContact.status, "active"), eq(contact.emailStatus, "valid"), sql`not ${blockedSql}`, sql`not ${inTalksSql}`, coldSql))
          .groupBy(...byPlace),
        // Added to its lists during the pause: they join as it goes on.
        db.select({ ...place, people: count(), first: sql<null>`null` }).from(contact).where(and(audienceWhere(row.id), notExists(enrolled))).groupBy(...byPlace),
      ])
    ).flat();
    return { people: groups.reduce((sum, group) => sum + group.people, 0), from: earliest(groups.map((group) => opens(row, group, now)), now), seen: [{ id: row.id, at: row.pausedAt }] };
  }
  if (what.kind === "mailboxes") {
    const paused = await db.select({ id: mailbox.id, at: mailbox.pausedAt }).from(mailbox).where(and(inArray(mailbox.id, what.ids), eq(mailbox.paused, true)));
    if (!paused.length) return null;
    const ids = paused.map((box) => box.id);
    const theirs = db.select({ id: campaignMailbox.campaignId }).from(campaignMailbox).where(inArray(campaignMailbox.mailboxId, ids));
    // Also what a mailbox began that the campaign no longer uses, as in `claimNext`.
    const free = sql`(${campaignContact.mailboxId} is null or not exists (select 1 from ${campaignMailbox} m where m.campaign_id = "campaign_contact"."campaign_id" and m.mailbox_id = "campaign_contact"."mailbox_id"))`;
    const where = and(eq(campaignContact.status, "active"), eq(campaign.status, "active"), or(inArray(campaignContact.mailboxId, ids), and(free, inArray(campaignContact.campaignId, theirs))));
    const [[{ people }], groups] = await Promise.all([
      db.select({ people: countDistinct(campaignContact.contactId) }).from(campaignContact).innerJoin(campaign, eq(campaign.id, campaignContact.campaignId)).where(where),
      db
        .select({ ...place, timeZone: campaign.timeZone, sendDays: campaign.sendDays, windowStart: campaign.windowStart, windowEnd: campaign.windowEnd, people: count(), first: min(campaignContact.nextSendAt) })
        .from(campaignContact)
        .innerJoin(campaign, eq(campaign.id, campaignContact.campaignId))
        .innerJoin(contact, eq(contact.id, campaignContact.contactId))
        .where(where)
        .groupBy(campaign.id, ...byPlace),
    ]);
    return { people, from: earliest(groups.map((group) => opens(group, group, now)), now), seen: paused };
  }
  const pauses = {
    newsletter: () => db.select({ id: newsletter.id, at: newsletter.pausedAt, auto: sql<null>`null` }).from(newsletter).where(and(eq(newsletter.id, what.id), eq(newsletter.status, "paused"), isNull(newsletter.seriesId))),
    brand: () => db.select({ id: brand.id, at: brand.stoppedAt, auto: sql<null>`null` }).from(brand).where(and(eq(brand.id, what.id), isNotNull(brand.stoppedAt))),
    sender: () => db.select({ id: brandSender.id, at: sql<null>`null`, auto: brandSender.autoPause }).from(brandSender).where(and(eq(brandSender.brandId, what.id), eq(brandSender.stream, what.kind === "sender" ? what.stream : "marketing"), isNotNull(brandSender.autoPause))),
  };
  const [row] = await pauses[what.kind]();
  if (!row) return null;
  const column = { newsletter: outgoingMail.newsletterId, brand: outgoingMail.brandId, sender: outgoingMail.senderId }[what.kind];
  const going = db.select({ one: sql`1` }).from(newsletter).where(and(eq(newsletter.id, outgoingMail.newsletterId), eq(newsletter.status, "active")));
  const [waiting] = await db
    .select({ people: sql<number>`count(distinct coalesce(${outgoingMail.contactId}::text, ${outgoingMail.toEmail}, ${outgoingMail.id}::text))::int`, first: min(outgoingMail.nextAttemptAt) })
    .from(outgoingMail)
    // One paused by itself stays paused when its brand or sender goes on.
    .where(and(eq(column, row.id), eq(outgoingMail.status, "queued"), what.kind === "newsletter" ? undefined : or(isNull(outgoingMail.newsletterId), sql`exists ${going}`)));
  return { people: waiting.people, from: later(waiting.first, now), seen: [{ id: row.id, at: row.auto ? new Date(row.auto.at) : row.at }] };
}
