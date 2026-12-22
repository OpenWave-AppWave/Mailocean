import { and, eq, sql } from "drizzle-orm";
import { appConnection, campaignContact, externalRef } from "@/db/schema";
import type { Tx } from "@/lib/db";

// Leads a member sent to Hydrophone: while it is connected it decides their stage and value (contract §4, record.status).
// The subqueries name the outer table themselves, like `blockedSql`, and are hashed once per query.
const deals = sql`select r.local_id from ${externalRef} r join ${appConnection} c on c.id = r.connection_id where c.state = 'active' and r.remote_type = 'deal' and r.local_type = 'contact' and r.erased_at is null`;
/** The contact has a deal in the connected Hydrophone. */
export const managedSql = sql<boolean>`"contact"."id"::text in (${deals})`;
/** That deal is open or won: no cold mail goes to the person. One nobody told us about yet is open. */
export const inTalksSql = sql<boolean>`"contact"."id"::text in (${deals} and coalesce(r.status->>'state', 'open') <> 'lost')`;

/** Asked with the contact's row locked: storing the link waits for that lock too. */
export async function isManaged(tx: Tx, contactId: string): Promise<boolean> {
  const { rows } = await tx.execute(sql`${deals} and r.local_id = ${contactId} limit 1`);
  return rows.length > 0;
}

/** A person sales talk to gets no more cold mail; a lost deal later does not start it again. */
export const stopSequences = (tx: Tx, contactId: string) =>
  tx.update(campaignContact).set({ status: "stopped", stopReason: "crm" }).where(and(eq(campaignContact.contactId, contactId), eq(campaignContact.status, "active")));
