import { and, eq } from "drizzle-orm";
import { appConnection, type ConnectionSettings, externalRef, oceanOutbox } from "@/db/schema";
import type { Executor, Tx } from "@/lib/db";
import type { Failure } from "./inbox";

// What every event asks before it changes something here.

type Connection = typeof appConnection.$inferSelect;
export const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
export const CLOSED: Failure = { ok: false, status: 409, code: "closed", message: "This connection was closed" };

/** The settings as they are now, held until the end; null when it was disconnected while the event waited. */
export async function openSettings(tx: Tx, connectionId: string): Promise<ConnectionSettings | null> {
  const [open] = await tx.select({ settings: appConnection.settings }).from(appConnection).where(and(eq(appConnection.id, connectionId), eq(appConnection.state, "active"))).for("share");
  return open?.settings ?? null;
}

/** The contact went to this app, perhaps over an earlier connection with it (K8), though the answer with the link may never have arrived. */
export async function wasSent(tx: Tx, { app, baseUrl }: Connection, contactId: string): Promise<boolean> {
  const [sent] = await tx.select({ id: oceanOutbox.id }).from(oceanOutbox).innerJoin(appConnection, eq(appConnection.id, oceanOutbox.connectionId)).where(and(eq(appConnection.app, app), eq(appConnection.baseUrl, baseUrl), eq(oceanOutbox.type, "record.send"), eq(oceanOutbox.subjectId, contactId))).limit(1);
  return sent !== undefined;
}

/** The other app deleted this person and has not got them again: nothing about them goes there, and no deal of theirs counts. */
export async function erasedThere(on: Pick<Executor, "select">, connectionId: string, contactId: string): Promise<boolean> {
  const links = await on.select({ erasedAt: externalRef.erasedAt }).from(externalRef).where(and(eq(externalRef.connectionId, connectionId), eq(externalRef.remoteType, "person"), eq(externalRef.localType, "contact"), eq(externalRef.localId, contactId)));
  return links.length > 0 && links.every((link) => link.erasedAt);
}
