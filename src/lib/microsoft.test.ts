import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { authorizeUrl, exchangeCode, idTokenEmail, MicrosoftError, newSignIn } from "@/lib/microsoft";
import { openPending, type PendingSignIn, sealPending } from "@/lib/microsoft-signin";

const app = { clientId: "00000000-0000-0000-0000-000000000001", clientSecret: "secret-value-123456789" };
const idToken = (claims: object) => `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.y`;
const saved = { url: process.env.BETTER_AUTH_URL, keys: process.env.ENCRYPTION_KEYS };

beforeAll(() => {
  process.env.BETTER_AUTH_URL = "https://mail.example.test";
  process.env.ENCRYPTION_KEYS = `k1:${randomBytes(32).toString("base64")}`;
});
afterAll(() => {
  process.env.BETTER_AUTH_URL = saved.url;
  process.env.ENCRYPTION_KEYS = saved.keys;
});

describe("Microsoft sign-in URL", () => {
  it("asks for IMAP and SMTP with a refresh token, PKCE S256 and the mailbox as login hint", () => {
    const signIn = newSignIn();
    expect(signIn.challenge).toBe(createHash("sha256").update(signIn.verifier).digest("base64url"));
    const url = new URL(authorizeUrl(app.clientId, signIn, "ola@firma.pl"));
    expect(url.origin + url.pathname).toBe("https://login.microsoftonline.com/common/oauth2/v2.0/authorize");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: app.clientId,
      response_type: "code",
      redirect_uri: "https://mail.example.test/api/microsoft/callback",
      state: signIn.state,
      code_challenge: signIn.challenge,
      code_challenge_method: "S256",
      login_hint: "ola@firma.pl",
    });
    expect(url.searchParams.get("scope")?.split(" ")).toEqual(expect.arrayContaining(["offline_access", "https://outlook.office.com/IMAP.AccessAsUser.All", "https://outlook.office.com/SMTP.Send"]));
    // The verifier never travels in the URL.
    expect(url.toString()).not.toContain(signIn.verifier);
  });
});

describe("exchangeCode", () => {
  it("sends the verifier and secret in the body and reads the signed-in address", async () => {
    let body = "";
    const f = (async (_url: string, init?: RequestInit) => {
      body = String(init?.body);
      return Response.json({ access_token: "at", refresh_token: "rt", expires_in: 3600, id_token: idToken({ preferred_username: "Ola@Firma.pl" }) });
    }) as typeof fetch;
    const tokens = await exchangeCode(app, "the-code", "the-verifier", f);
    expect(tokens).toMatchObject({ accessToken: "at", refreshToken: "rt", email: "ola@firma.pl" });
    expect(Object.fromEntries(new URLSearchParams(body))).toMatchObject({ grant_type: "authorization_code", code: "the-code", code_verifier: "the-verifier", client_secret: app.clientSecret });
  });

  it("tells an expired grant from other failures", async () => {
    const answer = (status: number, payload: object) => (async () => Response.json(payload, { status })) as unknown as typeof fetch;
    await expect(exchangeCode(app, "c", "v", answer(400, { error: "invalid_grant" }))).rejects.toEqual(new MicrosoftError("oauth_expired"));
    await expect(exchangeCode(app, "c", "v", answer(401, { error: "invalid_client" }))).rejects.toEqual(new MicrosoftError("oauth_failed"));
    const offline = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    await expect(exchangeCode(app, "c", "v", offline)).rejects.toEqual(new MicrosoftError("oauth_failed"));
  });

  it("prefers the email claim and ignores tokens it cannot read", () => {
    expect(idTokenEmail(idToken({ email: "A@B.pl", preferred_username: "x@y.pl" }))).toBe("a@b.pl");
    expect(idTokenEmail("garbage")).toBeNull();
    expect(idTokenEmail(undefined)).toBeNull();
  });
});

describe("pending sign-in cookie", () => {
  const pending = (overrides: Partial<PendingSignIn> = {}): PendingSignIn => ({
    state: "s".repeat(32),
    verifier: "v",
    memberId: "m",
    email: "ola@firma.pl",
    displayName: "Ola",
    dailyLimit: 30,
    minIntervalMinutes: 5,
    mode: "add",
    mailboxId: null,
    expiresAt: Date.now() + 60_000,
    ...overrides,
  });

  it("opens only for its own state, before it expires, and not after tampering", () => {
    const sealed = sealPending(pending());
    expect(openPending(sealed, "s".repeat(32))).toMatchObject({ email: "ola@firma.pl", verifier: "v" });
    expect(openPending(sealed, "t".repeat(32))).toBeNull();
    expect(openPending(sealPending(pending({ expiresAt: Date.now() - 1 })), "s".repeat(32))).toBeNull();
    expect(openPending(`${sealed.slice(0, -4)}AAAA`, "s".repeat(32))).toBeNull();
    expect(openPending(undefined, "s".repeat(32))).toBeNull();
  });
});
