import { and, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { appConnection, contact, externalRef, oceanOutbox, oceanProposal } from "@/db/schema";
import { db, type Executor, type Tx } from "@/lib/db";
import { eachAlone } from "@/lib/each-alone";
import type { EventData } from "@/lib/ocean/contract";
import { LEASE_MS } from "@/lib/ocean/delivery";
import type { Outcome } from "./inbox";
import { CLOSED, openSettings, UUID, wasSent } from "./links";
import type { Sender } from "./outbox";
import type { PeerApp } from "./peer";

// `record.erased`: a person or a deal was deleted in one app, and the other one hears of it by ids alone.

/** Decisions about an erasure wait this long; the law on personal data asks for one sooner. */
const WAIT_MS = 365 * 86_400_000;

/**
 * Tells every app that knows these contacts, in the transaction that deletes them and before their links lose
 * their use. `peer`: the app's own record; none when a hand-over was tried, perhaps over an earlier connection (K8), but
 * its answer never came. While a hand-over may still be under way the notice waits, so that it does not arrive first. For an app
 * that is disconnected it waits until they are connected again (`retryErasures`).
 */
export async function announceErasure(tx: Tx, actorId: string, contactIds: string[]) {
  const ids = sql.param(contactIds);
  const at = (date: Date) => sql`${sql.param(date, oceanOutbox.occurredAt)}::timestamp`;
  const now = new Date();
  const later = at(new Date(now.getTime() + LEASE_MS));
  await tx.execute(sql`
    insert into ${oceanOutbox} (connection_id, type, subject_type, subject_id, params, origin, actor_id, occurred_at, next_attempt_at)
    select r.connection_id, 'record.erased', 'contact', r.local_id, jsonb_build_object('peer', jsonb_build_object('type', r.remote_type, 'id', r.remote_id)), 'mailocean', ${actorId}, ${at(now)},
        case when exists (select 1 from ${oceanOutbox} o where o.connection_id = r.connection_id and o.subject_id = r.local_id and o.type = 'record.send' and o.state = 'pending') then ${later} else ${at(now)} end
      from ${externalRef} r
      where r.local_type = 'contact' and r.remote_type in ('person', 'lead') and r.erased_at is null and r.local_id = any(${ids}::text[])
    union all
    select distinct coalesce(c.id, old.id), 'record.erased', 'contact', o.subject_id, '{"peer": null}'::jsonb, 'mailocean', ${actorId}, ${at(now)}, ${later}
      from ${oceanOutbox} o join ${appConnection} old on old.id = o.connection_id
        left join ${appConnection} c on c.app = old.app and c.base_url = old.base_url and c.state = 'active'
      where o.type = 'record.send' and o.subject_id = any(${ids}::text[])
        and not exists (select 1 from ${externalRef} r where r.connection_id in (c.id, old.id) and r.remote_type = 'person' and r.local_type = 'contact' and r.local_id = o.subject_id)`);
}

export const recordErased: Sender<"record.erased"> = {
  content: async (row) => ({ ok: true, data: { scope: "person", ref: { type: "contact", id: row.subjectId }, peer: (row.params as { peer: EventData<"record.erased">["peer"] }).peer } }),
};

/**
 * An erasure must not be given up on after three days, for example because the other app is older: what this connection
 * did not get, or missed over any earlier one with the same app (K8), goes to it again.
 */
export async function retryErasures(on: Pick<Executor, "select" | "update">, { id, app, baseUrl }: { id: string; app: PeerApp; baseUrl: string }) {
  const same = on.select({ id: appConnection.id }).from(appConnection).where(and(eq(appConnection.app, app), eq(appConnection.baseUrl, baseUrl)));
  const undelivered = or(eq(oceanOutbox.state, "dead"), and(eq(oceanOutbox.state, "rejected"), eq(oceanOutbox.errorCode, "unsupported")), and(eq(oceanOutbox.state, "pending"), ne(oceanOutbox.connectionId, id)));
  await on
    .update(oceanOutbox)
    .set({ connectionId: id, state: "pending", attempts: 0, nextAttemptAt: new Date(), leaseUntil: null, leaseToken: null, errorCode: null, finishedAt: null })
    .where(and(eq(oceanOutbox.type, "record.erased"), undelivered, inArray(oceanOutbox.connectionId, same)));
}

/** Daily, for every app that is connected. */
export async function retryAllErasures() {
  await eachAlone("erasures", await db.select().from(appConnection).where(eq(appConnection.state, "active")), (connection) => retryErasures(db, connection));
}

/** One decision per app for a member: delete the contact here too, or keep it. The caller holds the contact. */
export async function askToErase(tx: Tx, connection: { id: string; app: PeerApp }, contactId: string, version: Date) {
  const [waiting] = await tx.select({ id: oceanProposal.id }).from(oceanProposal).where(and(eq(oceanProposal.subjectId, contactId), eq(oceanProposal.kind, "erasure"), eq(oceanProposal.sourceId, connection.id), inArray(oceanProposal.state, ["pending", "expired"])));
  if (waiting) return;
  await tx.insert(oceanProposal).values({ source: "connection", sourceId: connection.id, sourceName: connection.app === "adtsunami" ? "ADTsunami" : "Hydrophone", kind: "erasure", subjectType: "contact", subjectId: contactId, subjectVersion: version.toISOString(), params: {}, expiresAt: new Date(Date.now() + WAIT_MS) });
}

/**
 * A deal deleted there gives the lead's stage back to the team. A person deleted there stays here until a member decides
 * (Do potwierdzenia). Either way their id is remembered, so that nothing links it again.
 */
export async function applyErased(tx: Tx, connection: typeof appConnection.$inferSelect, { scope, ref, peer }: EventData<"record.erased">): Promise<Outcome<Record<string, never>>> {
  const done = { ok: true, value: {} } as const;
  if (!(await openSettings(tx, connection.id))) return CLOSED;
  // Recordings never come here.
  if (scope === "recording") return done;
  const type = connection.app === "hydrophone" ? scope : "lead";
  if (ref.type !== type || (type === "lead" && scope === "deal")) return { ok: false, status: 422, code: "invalid", message: "The scope does not fit the record" };
  const of = eq(externalRef.connectionId, connection.id);
  const [link] = await tx.select({ localType: externalRef.localType, localId: externalRef.localId, formerIds: externalRef.formerIds }).from(externalRef).where(and(of, eq(externalRef.remoteType, type), eq(externalRef.remoteId, ref.id)));
  const known = peer?.type === "contact" && UUID.test(peer.id) && (await wasSent(tx, connection, peer.id)) ? peer.id : null;
  // The record the other app names comes first: the link moves when two contacts became one person there.
  const contactId = known ?? (link?.localId || null);
  // The contact first, like every other change of a lead and its erasure.
  // The lead may have stood for somebody else here before; each of them is a question of its own. In the order of ids, like every deletion.
  const former = scope === "deal" ? [] : (link?.formerIds ?? []).filter((id) => id !== contactId);
  const asked = [...former, ...(contactId ? [contactId] : [])];
  const people = asked.length ? await tx.select({ id: contact.id, updatedAt: contact.updatedAt }).from(contact).where(inArray(contact.id, asked)).orderBy(contact.id).for("no key update") : [];
  const person = people.find(({ id }) => id === contactId);
  const gone = { erasedAt: new Date(), url: null, status: null, statusAt: null };
  // Also for one nobody here knows: what brings it may still be on its way (K37).
  const [fresh] = await tx
    .insert(externalRef)
    .values({ connectionId: connection.id, remoteType: type, remoteId: ref.id, localType: "contact", localId: contactId ?? "", ...gone })
    .onConflictDoUpdate({ target: [externalRef.connectionId, externalRef.remoteType, externalRef.remoteId], set: gone, setWhere: isNull(externalRef.erasedAt) })
    .returning({ id: externalRef.remoteId });
  // Once, also when the present contact was deleted here before.
  if (former.length) {
    for (const { id, updatedAt } of people) if (id !== contactId) await askToErase(tx, connection, id, updatedAt);
    await tx.update(externalRef).set({ formerIds: [] }).where(and(of, eq(externalRef.remoteType, type), eq(externalRef.remoteId, ref.id)));
  }
  if (scope === "deal" || !contactId || !person) return done;
  // A person's deals went with them.
  const cleared = connection.app === "hydrophone" ? await tx.update(externalRef).set(gone).where(and(of, eq(externalRef.localType, "contact"), eq(externalRef.localId, contactId), isNull(externalRef.erasedAt))).returning({ id: externalRef.remoteId }) : [];
  // Told before: a member has decided, or will.
  if (!fresh && !cleared.length) return done;
  await askToErase(tx, connection, contactId, person.updatedAt);
  return done;
}
