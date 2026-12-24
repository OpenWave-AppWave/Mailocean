import { createHmac, timingSafeEqual } from "node:crypto";
import { and, eq, sql, type SQL } from "drizzle-orm";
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

/** A person needs longer than this after the server took the message; a scanner does not. */
const SCANNER = sql.raw("interval '10 seconds'");
/**
 * The clicks of people, as a table (`mail_id`, `contact_id`, `variant`, `position`, `last_at`) of the messages `m` that
 * match. Mail services open links by themselves: the moment the message arrives, or every link within seconds. Such openings
 * are left out, and a person's later click on the same link counts.
 */
export const personClicks = (which: SQL) => sql`(
  select o.* from (
    select o.*, count(*) filter (where o.first_at < o.begun + ${SCANNER}) over (partition by o.mail_id) as at_once,
        (select count(*) from ${mailLink} l where l.newsletter_id = o.newsletter_id) as links
      from (select k.mail_id, k.position, k.first_at, k.last_at, m.contact_id, m.newsletter_id, m.variant, coalesce(m.accepted_at, m.attempted_at) as taken_at, min(k.first_at) over (partition by k.mail_id) as begun
        from ${mailClick} k join ${outgoingMail} m on m.id = k.mail_id where ${which}) o
  ) o where o.last_at > o.taken_at + ${SCANNER} and not (o.links > 1 and o.at_once = o.links and o.last_at < o.begun + ${SCANNER})
) clicks`;
