import { createHmac, timingSafeEqual } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { mailClick, mailLink, outgoingMail } from "@/db/schema";
import { db } from "@/lib/db";
import { derivedKeys } from "@/lib/secrets";

// A click link names a message and the place of a link in it, signed. Where it leads stands in the database, so nobody can
// make one that leads elsewhere.

const MAC_BYTES = 16;
const mac = (key: Buffer, what: Buffer) => createHmac("sha256", key).update(what).digest().subarray(0, MAC_BYTES);

export function clickUrl(mailId: string, position: number): string {
  const what = Buffer.concat([Buffer.from(mailId.replaceAll("-", ""), "hex"), Buffer.from([position >> 8, position & 255])]);
  return new URL(`/c/${Buffer.concat([what, mac(derivedKeys("mail-click")[0], what)]).toString("base64url")}`, process.env.BETTER_AUTH_URL).href;
}

function readToken(token: string) {
  const bytes = Buffer.from(token.slice(0, 64), "base64url");
  if (bytes.length !== 18 + MAC_BYTES) return null;
  const what = bytes.subarray(0, 18);
  if (!derivedKeys("mail-click").some((key) => timingSafeEqual(mac(key, what), bytes.subarray(18)))) return null;
  const hex = what.toString("hex", 0, 16);
  return { mailId: `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`, position: what.readUInt16BE(16) };
}

/** Where a click link leads; null for one we did not make. */
export async function linkOf(token: string) {
  const link = readToken(token);
  if (!link) return null;
  const [row] = await db
    .select({ url: mailLink.url })
    .from(outgoingMail)
    .innerJoin(mailLink, and(eq(mailLink.newsletterId, outgoingMail.newsletterId), eq(mailLink.position, link.position)))
    .where(eq(outgoingMail.id, link.mailId));
  return row ? { ...link, url: row.url } : null;
}

export const recordClick = ({ mailId, position }: { mailId: string; position: number }) => db.insert(mailClick).values({ mailId, position }).onConflictDoUpdate({ target: [mailClick.mailId, mailClick.position], set: { lastAt: sql`now()` } });
