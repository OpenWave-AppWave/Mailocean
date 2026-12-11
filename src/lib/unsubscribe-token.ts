import { createHmac, timingSafeEqual } from "node:crypto";
import { derivedKeys } from "@/lib/secrets";

// Signed reference to one unsubscribe link row: its uuid plus a truncated HMAC. The link row outlives
// campaigns, so links in delivered mail keep working after a campaign is deleted.
const MAC_BYTES = 16;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const mac = (key: Buffer, id: string) => createHmac("sha256", key).update(id).digest().subarray(0, MAC_BYTES);

export function unsubscribeToken(linkId: string): string {
  const [current] = derivedKeys("unsubscribe");
  return `${Buffer.from(linkId.replaceAll("-", ""), "hex").toString("base64url")}.${mac(current, linkId).toString("base64url")}`;
}

/** The link id when the token was signed with any current or previous key, otherwise null. */
export function verifyUnsubscribeToken(token: string): string | null {
  const [idPart, macPart, extra] = token.split(".");
  if (!idPart || !macPart || extra !== undefined || idPart.length > 32 || macPart.length > 32) return null;
  const hex = Buffer.from(idPart, "base64url").toString("hex");
  const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  if (!UUID.test(id)) return null;
  const given = Buffer.from(macPart, "base64url");
  if (given.length !== MAC_BYTES) return null;
  return derivedKeys("unsubscribe").some((key) => timingSafeEqual(given, mac(key, id))) ? id : null;
}
