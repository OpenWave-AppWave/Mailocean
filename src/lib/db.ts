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
