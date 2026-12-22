import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { appConnection, oceanOutbox, user } from "@/db/schema";
import { db, type Tx } from "@/lib/db";
import { postEvent } from "@/lib/ocean/client";
import { buildEvent, type EventData, type EventResult, type EventType } from "@/lib/ocean/contract";
import { classify, LEASE_MS, nextAttemptAt, type Outcome } from "@/lib/ocean/delivery";
import { fingerprint } from "@/lib/ocean/signature";
import { derivedKeys } from "@/lib/secrets";
import { knownCode, noteOutcome, peerOf } from "./connections";
import { client } from "./peer";

// Events on their way to another app: written with their cause, sent at once and, if that fails, again by the worker every
// minute it is due (from 1 minute up to 6 hours apart, about 3 days), each time under the same id.

export type OutboxRow = typeof oceanOutbox.$inferSelect;
/** How one type of event gets its content when it is sent, and what its answer changes here. */
export type Sender<T extends EventType> = {
  /** `code`: there is nothing to send any more, for example because the person was erased. */
  content: (row: OutboxRow) => Promise<{ ok: true; data: EventData<T> } | { ok: false; code: string }>;
  /** The part of the answer worth keeping: never links or anything about a person. */
  keep?: (result: EventResult<T>) => unknown;
  delivered?: (tx: Tx, row: OutboxRow, baseUrl: string, result: EventResult<T>) => Promise<unknown>;
};
export type Senders = { [T in EventType]?: Sender<T> };

/** How many are sent at the same moment, and in one go before a new look at what is due. */
const AT_ONCE = 5;

/** Takes what is due, so that no other process sends it for two minutes. The attempt counts from here on (K10). */
async function claim(ids?: string[]): Promise<OutboxRow[]> {
  const now = new Date();
  const free = and(
    eq(oceanOutbox.state, "pending"),
    lte(oceanOutbox.nextAttemptAt, now),
    or(isNull(oceanOutbox.notBefore), lte(oceanOutbox.notBefore, now)),
    or(isNull(oceanOutbox.leaseUntil), lte(oceanOutbox.leaseUntil, now)),
    ids && inArray(oceanOutbox.id, ids),
  );
  const due = db.select({ id: oceanOutbox.id }).from(oceanOutbox).where(free).orderBy(asc(oceanOutbox.nextAttemptAt)).limit(AT_ONCE).for("update", { skipLocked: true });
  return db
    .update(oceanOutbox)
    .set({ attempts: sql`${oceanOutbox.attempts} + 1`, leaseUntil: new Date(now.getTime() + LEASE_MS), leaseToken: randomUUID() })
    .where(inArray(oceanOutbox.id, due))
    .returning();
}

/** The event while nobody else took it: after the lease another process may have sent and settled it. */
const ours = (row: OutboxRow) => and(eq(oceanOutbox.id, row.id), eq(oceanOutbox.state, "pending"), row.leaseToken ? eq(oceanOutbox.leaseToken, row.leaseToken) : sql`false`);

async function send<T extends EventType>(row: OutboxRow, type: T, sender: Sender<T>): Promise<void> {
  const [connection] = await db.select().from(appConnection).where(eq(appConnection.id, row.connectionId));
  const finish = async (outcome: Outcome<T> | { kind: "rejected"; code: string }) => {
    const now = new Date();
    const next = outcome.kind === "retry" ? nextAttemptAt(row.attempts, now, outcome.retryAfterS) : null;
    const change =
      outcome.kind === "delivered"
        ? { state: "delivered" as const, result: sender.keep?.(outcome.result) ?? null, errorCode: null, finishedAt: now }
        : outcome.kind === "rejected"
          ? { state: "rejected" as const, errorCode: outcome.code, finishedAt: now }
          : next && outcome.kind === "retry"
            ? { nextAttemptAt: next, errorCode: knownCode(outcome.code) }
            : { state: "dead" as const, errorCode: outcome.kind === "retry" ? knownCode(outcome.code) : "closed", finishedAt: now };
    await db.transaction(async (tx) => {
      const [mine] = await tx
        .update(oceanOutbox)
        .set({ ...change, leaseUntil: null, leaseToken: null })
        .where(ours(row))
        .returning({ id: oceanOutbox.id });
      if (mine && outcome.kind === "delivered") await sender.delivered?.(tx, row, connection.baseUrl, outcome.result);
    });
  };
  if (connection?.state !== "active") return finish({ kind: "closed" });
  try {
    await attempt();
  } catch (error) {
    // Never the message: it could carry the content.
    console.error(`ocean-outbox: ${type} failed (${error instanceof Error ? error.name : "unknown"})`);
    await finish({ kind: "retry", code: "internal", retryAfterS: null });
  }

  async function attempt() {
    const content = await sender.content(row);
    if (!content.ok) return finish({ kind: "rejected", code: content.code });
    // Under one id always the same content: an earlier attempt may have arrived, and the other app knows it by its content.
    const prints = derivedKeys("ocean_outbox").map((key) => fingerprint(key, content.data));
    const before = row.params.print;
    if (before === undefined) {
      const [mine] = await db.update(oceanOutbox).set({ params: { ...row.params, print: prints[0] } }).where(ours(row)).returning({ id: oceanOutbox.id });
      if (!mine) return;
    } else if (!prints.some((print) => print === before)) return finish({ kind: "rejected", code: "changed" });
    const [actor] = row.actorId ? await db.select({ name: user.name, email: user.email }).from(user).where(eq(user.id, row.actorId)) : [];
    const event = buildEvent({ id: row.id, type, origin: "mailocean", actor: actor ? { name: actor.name.slice(0, 200), email: actor.email } : null, occurredAt: row.occurredAt, data: content.data });
    if (!event.ok) return finish({ kind: "rejected", code: event.error });
    const outcome = classify(type, await postEvent(client, peerOf(connection), row.id, event.body));
    await finish(outcome);
    await noteOutcome(connection.id, outcome);
  }
}

/** Sends what is due, or only `ids`. One event's trouble does not stop the others. */
export async function deliver(senders: Senders, ids?: string[]): Promise<number> {
  let sent = 0;
  for (;;) {
    const rows = await claim(ids);
    if (!rows.length) return sent;
    sent += rows.length;
    await Promise.all(
      rows.map(async (row) => {
        const type = row.type as EventType;
        const sender = senders[type] as Sender<EventType> | undefined;
        // One that could not even be settled (the database is away) is free again when its lease ends.
        if (sender) await send(row, type, sender).catch(() => console.error(`ocean-outbox: ${type} was not settled`));
      }),
    );
  }
}
