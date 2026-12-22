import { and, eq, isNull, sql } from "drizzle-orm";
import { appConnection, contact, externalRef, oceanOutbox, oceanProposal } from "@/db/schema";
import type { Tx } from "@/lib/db";
import type { EventData } from "@/lib/ocean/contract";
import { LEASE_MS } from "@/lib/ocean/delivery";
import type { Outcome } from "./inbox";
import { CLOSED, openSettings, UUID, wasSent } from "./links";
import type { Sender } from "./outbox";

// `record.erased`: a person or a deal was deleted in one app, and the other one hears of it by ids alone.

/** Decisions about an erasure wait this long; the law on personal data asks for one sooner. */
const WAIT_MS = 365 * 86_400_000;

/**
 * Tells every connected app that knows these contacts, in the transaction that deletes them and before their links lose
 * their use. `peer`: the app's own record; none when a hand-over was tried but its answer never came, so that one goes
 * after the attempt that may still be under way.
 */
export async function announceErasure(tx: Tx, actorId: string, contactIds: string[]) {
  const ids = sql.param(contactIds);
  const at = (date: Date) => sql`${sql.param(date, oceanOutbox.occurredAt)}::timestamp`;
  const now = new Date();
  await tx.execute(sql`
    insert into ${oceanOutbox} (connection_id, type, subject_type, subject_id, params, origin, actor_id, occurred_at, next_attempt_at)
    select r.connection_id, 'record.erased', 'contact', r.local_id, jsonb_build_object('peer', jsonb_build_object('type', r.remote_type, 'id', r.remote_id)), 'mailocean', ${actorId}, ${at(now)}, ${at(now)}
      from ${externalRef} r join ${appConnection} c on c.id = r.connection_id and c.state = 'active'
      where r.local_type = 'contact' and r.remote_type in ('person', 'lead') and r.erased_at is null and r.local_id = any(${ids}::text[])
    union all
    select distinct o.connection_id, 'record.erased', 'contact', o.subject_id, '{"peer": null}'::jsonb, 'mailocean', ${actorId}, ${at(now)}, ${at(new Date(now.getTime() + LEASE_MS))}
      from ${oceanOutbox} o join ${appConnection} c on c.id = o.connection_id and c.state = 'active'
      where o.type = 'record.send' and o.subject_id = any(${ids}::text[])
        and not exists (select 1 from ${externalRef} r where r.connection_id = o.connection_id and r.remote_type = 'person' and r.local_type = 'contact' and r.local_id = o.subject_id)`);
}

export const recordErased: Sender<"record.erased"> = {
  content: async (row) => ({ ok: true, data: { scope: "person", ref: { type: "contact", id: row.subjectId }, peer: (row.params as { peer: EventData<"record.erased">["peer"] }).peer } }),
};

/**
 * A deal deleted there gives the lead's stage back to the team. A person deleted there stays here until a member decides
 * (Do potwierdzenia). Either way their id is remembered, so that nothing links it again.
 */
export async function applyErased(tx: Tx, connection: typeof appConnection.$inferSelect, { scope, ref, peer }: EventData<"record.erased">): Promise<Outcome<Record<string, never>>> {
  const done = { ok: true, value: {} } as const;
  if (!(await openSettings(tx, connection.id))) return CLOSED;
  // Recordings never come here.
  if (scope === "recording") return done;
  const type = connection.app === "adtsunami" ? "lead" : scope;
  if (ref.type !== type) return { ok: false, status: 422, code: "invalid", message: "The scope does not fit the record" };
  const of = eq(externalRef.connectionId, connection.id);
  const [link] = await tx.select({ localType: externalRef.localType, localId: externalRef.localId }).from(externalRef).where(and(of, eq(externalRef.remoteType, type), eq(externalRef.remoteId, ref.id)));
  const known = peer?.type === "contact" && UUID.test(peer.id) && (await wasSent(tx, connection, peer.id)) ? peer.id : null;
  const contactId = link?.localId ?? known;
  if (!contactId) return done;
  // The contact first, like every other change of a lead and its erasure.
  const [person] = await tx.select({ updatedAt: contact.updatedAt }).from(contact).where(eq(contact.id, contactId)).for("no key update");
  const gone = { erasedAt: new Date(), url: null, status: null, statusAt: null };
  await tx
    .insert(externalRef)
    .values({ connectionId: connection.id, remoteType: type, remoteId: ref.id, localType: "contact", localId: contactId, ...gone })
    .onConflictDoUpdate({ target: [externalRef.connectionId, externalRef.remoteType, externalRef.remoteId], set: gone, setWhere: isNull(externalRef.erasedAt) });
  if (scope === "deal" || !person) return done;
  // A person's deals went with them.
  if (connection.app === "hydrophone") await tx.update(externalRef).set(gone).where(and(of, eq(externalRef.localType, "contact"), eq(externalRef.localId, contactId), isNull(externalRef.erasedAt)));
  const [waiting] = await tx.select({ id: oceanProposal.id }).from(oceanProposal).where(and(eq(oceanProposal.subjectId, contactId), eq(oceanProposal.kind, "erasure"), eq(oceanProposal.state, "pending")));
  if (!waiting)
    await tx.insert(oceanProposal).values({ source: "connection", sourceId: connection.id, sourceName: connection.app === "adtsunami" ? "ADTsunami" : "Hydrophone", kind: "erasure", subjectType: "contact", subjectId: contactId, subjectVersion: person.updatedAt.toISOString(), params: {}, expiresAt: new Date(Date.now() + WAIT_MS) });
  return done;
}
