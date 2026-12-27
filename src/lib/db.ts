import { type Column, eq, isNull } from "drizzle-orm";
import { DrizzleQueryError } from "drizzle-orm/errors";
import { drizzle } from "drizzle-orm/node-postgres";

// Without a timeout a stalled database would hang every request, health checks included.
export const db = drizzle({
  connection: { connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 },
});

// A connection the database ends (a restart, for one) says so by an event, and without a listener that stops the process.
// The pool speaks for idle connections and replaces them; one in use is heard on the connection itself, and its next
// query fails. Only the code: the message can name the server.
db.$client.on("error", (error: Error & { code?: string }) => console.error(`database connection lost (${error.code ?? "unknown"})`));
db.$client.on("connect", (client) => void client.on("error", () => {}));

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
/** A time column still holds what somebody saw; null: it was empty. */
export const atMoment = (column: Column, seen: Date | null) => (seen ? eq(column, seen) : isNull(column));
/** Something paused, as its page showed it: resuming anything else is refused. */
export type Seen = { id: string; at: Date | null };

/** The pool or an open transaction: a function that takes one can join its caller's transaction. */
export type Executor = Pick<typeof db, "select" | "insert" | "update" | "delete" | "execute" | "transaction">;

/**
 * Drizzle errors carry every bound value in their message, and Next.js logs errors that escape an action.
 * Awaits `work` and rethrows query failures as a plain error with only the Postgres code.
 */
export async function withoutQueryValues<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (!(error instanceof DrizzleQueryError)) throw error;
    const code = (error.cause as { code?: string } | undefined)?.code ?? "unknown";
    throw new Error(`database query failed (${code})`);
  }
}

export const errorCode = (error: unknown): string => {
  const e = error as { code?: unknown; cause?: unknown } | null;
  if (typeof e?.code === "string") return e.code;
  return e?.cause ? errorCode(e.cause) : "";
};
// 40P01 and 40001: two transactions in each other's way, one of them has to come again.
// 08P01 is a query the driver could not send, so it is the message. SQLSTATE 08 (connection), 53 (resources), 57 (shutdown) and socket errors: the database, not the message.
export const databaseUnavailable = (error: unknown) => /^(08(?!P01)|53|57|40P01|40001)|^E(CONNREFUSED|CONNRESET|PIPE|TIMEDOUT)$|^ENOTFOUND$/.test(errorCode(error)) || connectionLost(error);
/** The driver's own words for a connection it lost, or could not get in time, come without a code. */
export const connectionLost = (error: unknown): boolean => {
  const e = error as { message?: unknown; cause?: unknown } | null;
  return /^(Connection terminated|timeout exceeded when trying to connect|Client has encountered a connection error)/.test(String(e?.message ?? "")) || (Boolean(e?.cause) && connectionLost(e?.cause));
};
