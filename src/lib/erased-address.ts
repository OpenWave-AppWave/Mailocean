import { createHmac } from "node:crypto";
import { inArray, sql } from "drizzle-orm";
import { erasedAddress } from "@/db/schema";
import { normaliseEmail } from "@/lib/contact-import";
import { db, type Executor } from "@/lib/db";
import { derivedKeys } from "@/lib/secrets";

// People who were erased must not come back by an import or another app, and the unsubscribe links in mail they already
// have must go on working. Their address is not kept for that, only a keyed hash of it.

/** The newest key's first; rows made with an older key of ENCRYPTION_KEYS are still found. */
export const addressHashes = (email: string) => derivedKeys("erased-address").map((key) => createHmac("sha256", key).update(normaliseEmail(email)).digest("base64url"));
export const addressHash = (email: string) => addressHashes(email)[0];

/** Those of `emails` that belong to somebody who was erased and must not be added or written to. */
export async function erasedAmong(emails: string[], on: Executor = db): Promise<Set<string>> {
  const byHash = new Map(emails.flatMap((email) => addressHashes(email).map((hash) => [hash, email] as const)));
  if (!byHash.size) return new Set();
  // One array instead of a parameter per address: an import has hundreds, and more than one key.
  const rows = await on.select({ hash: erasedAddress.hash }).from(erasedAddress).where(sql`${erasedAddress.hash} = any(${sql.param([...byHash.keys()])})`);
  return new Set(rows.map((row) => byHash.get(row.hash) as string));
}

/** Keeps these hashes away for good; `unsubscribed` when they asked for it themselves. */
export async function keepAway(rows: { hash: string; unsubscribed: boolean }[], on: Executor = db) {
  if (!rows.length) return;
  await on
    .insert(erasedAddress)
    .values(rows)
    .onConflictDoUpdate({ target: erasedAddress.hash, set: { unsubscribed: sql`${erasedAddress.unsubscribed} or excluded.unsubscribed` } });
}

/** A member adds the person again on purpose. Returns whether they had unsubscribed: then the address goes to the blocklist. */
export async function readmit(email: string, on: Executor): Promise<boolean> {
  const rows = await on.delete(erasedAddress).where(inArray(erasedAddress.hash, addressHashes(email))).returning({ unsubscribed: erasedAddress.unsubscribed });
  return rows.some((row) => row.unsubscribed);
}
