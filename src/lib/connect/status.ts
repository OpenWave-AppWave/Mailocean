import { and, desc, eq } from "drizzle-orm";
import { appConnection, type ConnectionSettings, contact, externalRef, type LEAD_STATUSES, oceanOutbox } from "@/db/schema";
import { MAX_LEAD_VALUE, setLeadDetails, setLeadStage } from "@/lib/crm";
import type { Tx } from "@/lib/db";
import { stopSequences } from "@/lib/deals";
import { type EventData, fromMinor } from "@/lib/ocean/contract";
import type { Origin } from "@/lib/origin";
import { leadsThere } from "./handover";
import type { Outcome } from "./inbox";

// `record.status`: how a lead sent to Hydrophone is doing there.

export type DealStatus = { stage: { id: string; name: string }; state: "open" | "won" | "lost"; amountMinor: number | null; currency: string | null };
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

export async function applyStatus(tx: Tx, connection: typeof appConnection.$inferSelect, data: EventData<"record.status">): Promise<Outcome<Record<string, never>>> {
  const done = { ok: true, value: {} } as const;
  const missing = { ok: false, status: 404, code: "not_found", message: "This lead was not sent from here" } as const;
  if (data.ref.type !== "contact" || !UUID.test(data.ref.id)) return missing;
  // Disconnected while this waited: the lead is the team's again.
  const [open] = await tx.select({ settings: appConnection.settings }).from(appConnection).where(and(eq(appConnection.id, connection.id), eq(appConnection.state, "active"))).for("share");
  if (!open) return { ok: false, status: 409, code: "closed", message: "This connection was closed" };
  // Then the contact, like every other change of a lead and its erasure.
  const [person] = await tx.select({ stage: contact.leadStatus }).from(contact).where(eq(contact.id, data.ref.id)).for("update");
  const key = and(eq(externalRef.connectionId, connection.id), eq(externalRef.remoteType, "deal"), eq(externalRef.remoteId, data.deal.id));
  const [link] = await tx.select().from(externalRef).where(key).for("update");
  if (link && (link.localType !== "contact" || link.localId !== data.ref.id)) return missing;
  if (link?.erasedAt || (link && !person)) return { ok: false, status: 409, code: "erased_here", message: "This person was erased here" };
  if (!person) return missing;
  if (!link) {
    // The lead arrived there, but the answer that said so did not arrive here; perhaps over an earlier connection with
    // the same app (K8).
    const [sent] = await tx.select({ id: oceanOutbox.id }).from(oceanOutbox).innerJoin(appConnection, eq(appConnection.id, oceanOutbox.connectionId)).where(and(eq(appConnection.app, connection.app), eq(appConnection.baseUrl, connection.baseUrl), eq(oceanOutbox.type, "record.send"), eq(oceanOutbox.subjectId, data.ref.id))).orderBy(desc(oceanOutbox.occurredAt)).limit(1);
    if (!sent) return missing;
  }
  const changedAt = new Date(data.changedAt);
  if (link?.statusAt && changedAt < link.statusAt) return done;
  const status: DealStatus = { stage: data.stage, state: data.state, amountMinor: data.amountMinor, currency: data.currency };
  const change = { url: leadsThere(data.deal.url, connection.baseUrl) ? data.deal.url : null, status, statusAt: changedAt };
  if (link) await tx.update(externalRef).set(change).where(key);
  else await tx.insert(externalRef).values({ connectionId: connection.id, remoteType: "deal", remoteId: data.deal.id, localType: "contact", localId: data.ref.id, ...change });

  const by: Origin = { kind: "connection", id: connection.id, name: "Hydrophone" };
  const stage = data.state === "open" ? openStage(open.settings, data.stage.id, person.stage) : data.state;
  if (stage) await setLeadStage(data.ref.id, stage, by, undefined, tx);
  await setLeadDetails(data.ref.id, { value: zlotys(status) }, by, tx);
  if (data.state !== "lost") await stopSequences(tx, data.ref.id);
  return done;
}

/** What the card says this stage stands for. Without a word on it nothing changes, except that a deal taken back from won or lost is open again. */
function openStage({ stages = {} }: ConnectionSettings, remoteStage: string, current: (typeof LEAD_STATUSES)[number] | null) {
  if (Object.hasOwn(stages, remoteStage)) return stages[remoteStage];
  return current === "won" || current === "lost" || current === null ? "in_progress" : null;
}

/** The pipeline counts whole zlotys; another currency is shown on the lead and left out of the sums. */
function zlotys({ amountMinor, currency }: DealStatus): number | null {
  const amount = amountMinor === null || currency !== "PLN" ? null : fromMinor(amountMinor, currency);
  return amount === null ? null : Math.min(Math.round(Number(amount)), MAX_LEAD_VALUE);
}
