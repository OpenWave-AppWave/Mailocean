import { z } from "zod";
import { addMicrosoftMailbox, reconnectMicrosoftMailbox, type Tester } from "@/lib/mailboxes";
import { exchangeCode, MicrosoftError, microsoftApp } from "@/lib/microsoft";
import { decryptSecret, encryptSecret } from "@/lib/secrets";
import type { Result } from "@/lib/team";

/** What a "Connect with Microsoft" started with, kept in an encrypted cookie named after its state until the callback. */
const pendingSchema = z.object({
  state: z.string(),
  verifier: z.string(),
  memberId: z.string(),
  email: z.string(),
  displayName: z.string(),
  dailyLimit: z.number().int(),
  minIntervalMinutes: z.number().int(),
  // add: back to the new mailbox; popup: a bulk import window; reconnect: an existing mailbox.
  mode: z.enum(["add", "popup", "reconnect"]),
  mailboxId: z.string().nullable(),
  expiresAt: z.number(),
});
export type PendingSignIn = z.infer<typeof pendingSchema>;

export const PENDING_TTL_MS = 10 * 60_000;
export const pendingCookie = (state: string) => `mo_ms_${state}`;
const aad = (state: string) => `microsoft_signin:${state}`;

export const sealPending = (pending: PendingSignIn) => encryptSecret(JSON.stringify(pending), aad(pending.state));

/** The pending sign-in for this state, or null when the cookie is missing, tampered with, for another state or old. */
export function openPending(sealed: string | undefined, state: string, now = Date.now()): PendingSignIn | null {
  if (!sealed) return null;
  try {
    const parsed = pendingSchema.safeParse(JSON.parse(decryptSecret(sealed, aad(state))));
    return parsed.success && parsed.data.state === state && parsed.data.expiresAt > now ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * Finishes a sign-in: the same member who started it, tokens for the code, the account that signed in must be the
 * mailbox's address, then the mailbox is added (or its sign-in renewed) after SMTP and IMAP work with the token.
 */
export async function completeSignIn(
  memberId: string,
  pending: PendingSignIn,
  code: string,
  deps: { exchange?: typeof exchangeCode; tester?: Tester; checkDns?: (domainId: string) => Promise<unknown> } = {},
): Promise<Result<{ mailboxId: string }>> {
  if (pending.memberId !== memberId) return { ok: false, error: "microsoft_signin_expired" };
  const app = await microsoftApp();
  if (!app) return { ok: false, error: "microsoft_not_configured" };
  let tokens: Awaited<ReturnType<typeof exchangeCode>>;
  try {
    tokens = await (deps.exchange ?? exchangeCode)(app, code, pending.verifier);
  } catch (error) {
    return { ok: false, error: error instanceof MicrosoftError ? error.code : "oauth_failed" };
  }
  if (!tokens.refreshToken) return { ok: false, error: "oauth_failed" };
  if (tokens.email !== pending.email) return { ok: false, error: "microsoft_account_mismatch" };
  const signedIn = { email: pending.email, refreshToken: tokens.refreshToken, accessToken: tokens.accessToken };
  if (pending.mode === "reconnect") {
    if (!pending.mailboxId) return { ok: false, error: "not_found" };
    const result = await reconnectMicrosoftMailbox(memberId, pending.mailboxId, signedIn, deps.tester);
    return result.ok ? { ok: true, mailboxId: pending.mailboxId } : result;
  }
  const result = await addMicrosoftMailbox(
    memberId,
    { ...signedIn, displayName: pending.displayName, dailyLimit: pending.dailyLimit, minIntervalMinutes: pending.minIntervalMinutes, signature: null },
    deps,
  );
  return result.ok ? { ok: true, mailboxId: result.id } : result;
}
