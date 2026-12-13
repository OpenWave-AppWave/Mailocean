import type { mailbox } from "@/db/schema";
import type { Credentials } from "@/lib/mail-connection";
import { mailboxAccessToken } from "@/lib/microsoft";
import { decryptSecret } from "@/lib/secrets";

type Box = Pick<typeof mailbox.$inferSelect, "id" | "provider" | "username" | "password" | "oauthRefreshToken">;

export const passwordAad = (id: string) => `mailbox:${id}:password`;

/**
 * How a stored mailbox signs in: a fresh OAuth access token for Microsoft 365, the decrypted password otherwise.
 * A Microsoft sign-in that no longer works throws an error with code "oauth_expired" (see mapConnectionError).
 */
export async function credentialsOf(box: Box): Promise<Credentials> {
  if (box.provider === "microsoft") return { username: box.username, accessToken: await mailboxAccessToken(box) };
  if (!box.password) throw new Error(`mailbox ${box.id} has no password`);
  return { username: box.username, password: decryptSecret(box.password, passwordAad(box.id)) };
}
