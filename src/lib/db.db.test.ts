import { execFile } from "node:child_process";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { expect, it } from "vitest";

// In a process of its own: an unheard connection error ends the one it happens in.
const script = `
  import pg from "pg";
  import { sql } from "drizzle-orm";
  const { db } = await import(${JSON.stringify(pathToFileURL("src/lib/db.ts").href)});
  const other = new pg.Client(process.env.DATABASE_URL);
  await other.connect();
  const pid = async (on) => (await on.execute(sql\`select pg_backend_pid() as pid\`)).rows[0].pid;
  const end = async (id) => {
    await other.query("select pg_terminate_backend($1)", [id]);
    await new Promise((done) => setTimeout(done, 300));
  };
  const idle = await pid(db);
  await end(idle);
  console.log("idle", (await pid(db)) !== idle);
  // Waiting for something else in the middle of a transaction.
  await db.transaction(async (tx) => { await end(await pid(tx)); await pid(tx); }).then(() => console.log("kept"), () => console.log("transaction failed"));
  console.log("after", typeof (await pid(db)));
  await other.end();
  await db.$client.end();
`;

it("outlives connections the database ends, idle or in a transaction, and tells no details", async () => {
  const { stdout, stderr } = await promisify(execFile)(process.execPath, ["--disable-warning=ExperimentalWarning", "--input-type=module", "-e", script], { env: process.env });
  expect(stdout.trim().split("\n")).toEqual(["idle true", "transaction failed", "after number"]);
  expect(stderr).toContain("database connection lost (57P01)");
  expect(stderr).not.toMatch(/terminating|localhost|127\.0\.0\.1|postgres:/);
});
