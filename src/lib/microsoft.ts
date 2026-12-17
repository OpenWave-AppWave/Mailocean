import { createHash, randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { mailbox } from "@/db/schema";
import { secret } from "@/lib/app-secrets";
import { db } from "@/lib/db";
import { readJson } from "@/lib/read-capped";
import { decryptSecret, encryptSecret } from "@/lib/secrets";

// Microsoft 365 and Outlook.com mailboxes (feature 019): OAuth 2.0 authorization code flow with PKCE on the
// "common" endpoint (any organisation and personal accounts), then XOAUTH2 for SMTP and IMAP.
const AUTHORITY = "https://login.microsoftonline.com/common/oauth2/v2.0";
// openid + email name the account that signed in; offline_access gives a refresh token.
export const SCOPES = "openid email offline_access https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send";
const TOKEN_SCOPES = "offline_access https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send";

export const oauthAad = (mailboxId: string) => `mailbox:${mailboxId}:oauth`;
export const redirectUri = () => new URL("/api/microsoft/callback", process.env.BETTER_AUTH_URL).toString();

export async function microsoftApp() {
  const [clientId, clientSecret] = await Promise.all([secret("microsoft_client_id"), secret("microsoft_client_secret")]);
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

const base64url = (bytes: Buffer) => bytes.toString("base64url");

/** A fresh state and PKCE pair for one sign-in. */
export function newSignIn() {
  const verifier = base64url(randomBytes(32));
  return { state: base64url(randomBytes(24)), verifier, challenge: base64url(createHash("sha256").update(verifier).digest()) };
}

export function authorizeUrl(clientId: string, signIn: { state: string; challenge: string }, loginHint: string) {
  const url = new URL(`${AUTHORITY}/authorize`);
  url.search = new URLSearchParams({
    client_id: clientId,
    response_type: "code",
    response_mode: "query",
    redirect_uri: redirectUri(),
    scope: SCOPES,
    state: signIn.state,
    code_challenge: signIn.challenge,
    code_challenge_method: "S256",
    login_hint: loginHint,
    prompt: "select_account",
  }).toString();
  return url.toString();
}

export class MicrosoftError extends Error {
  constructor(readonly code: "oauth_failed" | "oauth_expired") {
    super(code);
  }
}

type Tokens = { accessToken: string; refreshToken: string | null; expiresAt: number; email: string | null };

/** The address in an ID token received straight from the token endpoint over TLS (OIDC Core 3.1.3.7). */
export function idTokenEmail(idToken: string | undefined) {
  if (!idToken) return null;
  try {
    const claims = JSON.parse(Buffer.from(idToken.split(".")[1] ?? "", "base64url").toString("utf8")) as { email?: unknown; preferred_username?: unknown };
    const address = typeof claims.email === "string" ? claims.email : typeof claims.preferred_username === "string" ? claims.preferred_username : null;
    return address?.trim().toLowerCase() || null;
  } catch {
    return null;
  }
}

async function tokenRequest(app: { clientId: string; clientSecret: string }, body: Record<string, string>, f: typeof fetch): Promise<Tokens> {
  let response: Response;
  try {
    response = await f(`${AUTHORITY}/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: app.clientId, client_secret: app.clientSecret, ...body }).toString(),
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new MicrosoftError("oauth_failed");
  }
  // Tokens are a few KB.
  const payload = ((await readJson(response, 64_000).catch(() => null)) ?? {}) as { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown; id_token?: unknown; error?: unknown };
  // invalid_grant: the refresh token was revoked, expired or the password changed: a member must sign in again.
  if (!response.ok) throw new MicrosoftError(payload.error === "invalid_grant" ? "oauth_expired" : "oauth_failed");
  if (typeof payload.access_token !== "string") throw new MicrosoftError("oauth_failed");
  return {
    accessToken: payload.access_token,
    refreshToken: typeof payload.refresh_token === "string" ? payload.refresh_token : null,
    expiresAt: Date.now() + (typeof payload.expires_in === "number" ? payload.expires_in : 3600) * 1000,
    email: idTokenEmail(typeof payload.id_token === "string" ? payload.id_token : undefined),
  };
}

/** Trades the code from the callback (with its PKCE verifier) for tokens and the signed-in address. */
export function exchangeCode(app: { clientId: string; clientSecret: string }, code: string, verifier: string, f: typeof fetch = fetch) {
  return tokenRequest(app, { grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: redirectUri(), scope: SCOPES }, f);
}

// Access tokens live about an hour; each process keeps its own, renewed a minute early.
const accessTokens = new Map<string, { token: string; expiresAt: number }>();

/**
 * An access token for a stored Microsoft mailbox, refreshed when needed. Microsoft may rotate the refresh token;
 * the new one is stored encrypted at once. Throws MicrosoftError("oauth_expired") when a new sign-in is needed.
 */
export async function mailboxAccessToken(box: { id: string; oauthRefreshToken: string | null }, f: typeof fetch = fetch): Promise<string> {
  const cached = accessTokens.get(box.id);
  if (cached && cached.expiresAt - 60_000 > Date.now()) return cached.token;
  const app = await microsoftApp();
  if (!app || !box.oauthRefreshToken) throw new MicrosoftError("oauth_expired");
  const tokens = await tokenRequest(app, { grant_type: "refresh_token", refresh_token: decryptSecret(box.oauthRefreshToken, oauthAad(box.id)), scope: TOKEN_SCOPES }, f);
  if (tokens.refreshToken) await db.update(mailbox).set({ oauthRefreshToken: encryptSecret(tokens.refreshToken, oauthAad(box.id)) }).where(eq(mailbox.id, box.id));
  accessTokens.set(box.id, { token: tokens.accessToken, expiresAt: tokens.expiresAt });
  return tokens.accessToken;
}

/** Forgets a cached token (after a new sign-in or when the mailbox is removed). */
export const forgetAccessToken = (mailboxId: string) => accessTokens.delete(mailboxId);
