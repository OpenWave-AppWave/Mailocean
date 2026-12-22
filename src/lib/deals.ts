import { and, eq, inArray, sql } from "drizzle-orm";
import { appConnection, campaignContact, externalRef } from "@/db/schema";
import type { Tx } from "@/lib/db";

// Leads a member sent to Hydrophone (contract §4, record.status). The subqueries name the outer table themselves, like
// `blockedSql`, and are hashed once per query.
const deals = sql`select r.local_id from ${externalRef} r join ${appConnection} c on c.id = r.connection_id where r.remote_type = 'deal' and r.local_type = 'contact'`;
const connected = sql`${deals} and r.erased_at is null and c.state = 'active'`;
/** The contact has a deal in the connected Hydrophone, which then decides its stage and value. */
export const managedSql = sql<boolean>`"contact"."id"::text in (${connected})`;
/**
 * That deal is open or won: no cold mail goes to the person. One nobody told us about yet is open. Neither
 * disconnecting nor deleting the deal there changes it, or people would get mail nobody meant to send; a member ends it
 * then by marking the lead lost.
 */
const talking = sql`coalesce(r.status->>'state', 'open') <> 'lost'`;
export const inTalksSql = sql<boolean>`("contact"."id"::text in (${connected} and ${talking}) or ("contact"."lead_status" is distinct from 'lost' and "contact"."id"::text in (${deals} and ${talking})))`;

/** Asked with the contact's row locked: storing the link waits for that lock too. */
export async function isManaged(tx: Tx, contactId: string): Promise<boolean> {
  const { rows } = await tx.execute(sql`${connected} and r.local_id = ${contactId} limit 1`);
  return rows.length > 0;
}

/**
 * A person sales talk to gets no more cold mail; a lost deal later does not start it again. An enrolment that is being
 * sent at this moment is left to `prepare` in sending.ts, which asks again before every message.
 */
export const stopSequences = (tx: Tx, contactId: string) => {
  const running = tx.select({ id: campaignContact.id }).from(campaignContact).where(and(eq(campaignContact.contactId, contactId), eq(campaignContact.status, "active"))).for("update", { skipLocked: true });
  return tx.update(campaignContact).set({ status: "stopped", stopReason: "crm" }).where(inArray(campaignContact.id, running));
};
