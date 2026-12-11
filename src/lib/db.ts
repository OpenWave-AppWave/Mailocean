import { drizzle } from "drizzle-orm/node-postgres";

// Without a timeout a stalled database would hang every request, health checks included.
export const db = drizzle({
  connection: { connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 },
});
