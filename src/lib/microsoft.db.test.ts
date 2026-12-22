import { randomBytes } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { appSecret, mailbox } from "@/db/schema";
import { clearSecret, setSecret } from "@/lib/app-secrets";
import { db } from "@/lib/db";
import type { Credentials } from "@/lib/mail-connection";
import { checkMailbox } from "@/lib/mailboxes";
import { forgetAccessToken, mailboxAccessToken, MicrosoftError, oauthAad } from "@/lib/microsoft";
import { completeSignIn, type PendingSignIn } from "@/lib/microsoft-signin";
import { decryptSecret } from "@/lib/secrets";
import { createMember } from "@/lib/team";
import { signedIn } from "@/test/signed-in";

let member: string;
const tag = () => randomBytes(4).toString("hex");
const works = async () => ({ smtp: null, imap: null });
const noDns = async () => undefined;

beforeAll(async () => {
  const created = await createMember(`ms.${tag()}@db-test.example`, "Ms", "db-test-password-1234");
  if (!created.ok) throw new Error(created.error);
  member = created.userId;
  // Shape-checked only: no call to Microsoft.
  expect(await setSecret("microsoft_client_id", "00000000-0000-0000-0000-0000000000aa", await signedIn(member))).toEqual({ ok: true });
  expect(await setSecret("microsoft_client_secret", "db-test-client-secret-value", await signedIn(member))).toEqual({ ok: true });
});

afterAll(async () => {
  await db.delete(appSecret).where(inArray(appSecret.name, ["microsoft_client_id", "microsoft_client_secret"]));
  await db.$client.end();
});

const pending = (email: string, overrides: Partial<PendingSignIn> = {}): PendingSignIn => ({
  state: "s".repeat(32),
  verifier: "verifier",
  memberId: member,
  email,
  displayName: "Ola z Firmy",
  dailyLimit: 40,
  minIntervalMinutes: 7,
  mode: "add",
  mailboxId: null,
  expiresAt: Date.now() + 60_000,
  ...overrides,
});
const signedInAs = (email: string | null, refreshToken = "refresh-1") => async () => ({ accessToken: "access-1", refreshToken, expiresAt: Date.now() + 3_600_000, email });

describe("Connect with Microsoft", () => {
  it("adds the mailbox with Microsoft's servers, the token encrypted and no password, after an XOAUTH2 test", async () => {
    const email = `ola.${tag()}@firma-${tag()}.example`;
    const seen: Credentials[] = [];
    const tester = async (_smtp: unknown, _imap: unknown, credentials: Credentials) => {
      seen.push(credentials);
      return { smtp: null, imap: null };
    };
    const result = await completeSignIn(await signedIn(member), pending(email), "code", { exchange: signedInAs(email), tester, checkDns: noDns });
    if (!result.ok) throw new Error(result.error);
    expect(seen).toEqual([{ username: email, accessToken: "access-1" }]);
    const [row] = await db.select().from(mailbox).where(eq(mailbox.id, result.mailboxId));
    expect(row).toMatchObject({ provider: "microsoft", password: null, smtpHost: "smtp.office365.com", smtpPort: 587, imapHost: "outlook.office365.com", imapPort: 993, displayName: "Ola z Firmy", dailyLimit: 40, minIntervalMinutes: 7, status: "ok" });
    expect(row.oauthRefreshToken).not.toContain("refresh-1");
    expect(decryptSecret(row.oauthRefreshToken ?? "", oauthAad(row.id))).toBe("refresh-1");
  });

  it("refuses another account, another member's sign-in and a failed test", async () => {
    const email = `jan.${tag()}@firma-${tag()}.example`;
    expect(await completeSignIn(await signedIn(member), pending(email), "code", { exchange: signedInAs("someone.else@firma.example"), tester: works, checkDns: noDns })).toEqual({ ok: false, error: "microsoft_account_mismatch" });
    expect(await completeSignIn({ id: "another-member", sessionId: "x" }, pending(email), "code", { exchange: signedInAs(email), tester: works, checkDns: noDns })).toEqual({ ok: false, error: "microsoft_signin_expired" });
    const smtpOff = async () => ({ smtp: "wrong_password" as const, imap: null });
    expect(await completeSignIn(await signedIn(member), pending(email), "code", { exchange: signedInAs(email), tester: smtpOff, checkDns: noDns })).toEqual({ ok: false, error: "smtp_wrong_password" });
    const expired = async () => {
      throw new MicrosoftError("oauth_expired");
    };
    expect(await completeSignIn(await signedIn(member), pending(email), "code", { exchange: expired, tester: works, checkDns: noDns })).toEqual({ ok: false, error: "oauth_expired" });
    expect(await db.select().from(mailbox).where(eq(mailbox.email, email))).toEqual([]);
  });

  it("renews the sign-in of a stored mailbox only with its own account", async () => {
    const email = `kasia.${tag()}@firma-${tag()}.example`;
    const added = await completeSignIn(await signedIn(member), pending(email), "code", { exchange: signedInAs(email), tester: works, checkDns: noDns });
    if (!added.ok) throw new Error(added.error);
    await db.update(mailbox).set({ status: "auth_failed", statusDetail: "smtp_oauth_expired" }).where(eq(mailbox.id, added.mailboxId));
    const reconnect = pending(email, { mode: "reconnect", mailboxId: added.mailboxId });
    expect(await completeSignIn(await signedIn(member), reconnect, "code", { exchange: signedInAs("other@firma.example"), tester: works })).toEqual({ ok: false, error: "microsoft_account_mismatch" });
    expect(await completeSignIn(await signedIn(member), reconnect, "code", { exchange: signedInAs(email, "refresh-2"), tester: works })).toEqual({ ok: true, mailboxId: added.mailboxId });
    const [row] = await db.select().from(mailbox).where(eq(mailbox.id, added.mailboxId));
    expect(row).toMatchObject({ status: "ok", statusDetail: null });
    expect(decryptSecret(row.oauthRefreshToken ?? "", oauthAad(row.id))).toBe("refresh-2");
  });
});

describe("access tokens for stored Microsoft mailboxes", () => {
  it("refresh once, store a rotated refresh token, and report an expired sign-in", async () => {
    const email = `tok.${tag()}@firma-${tag()}.example`;
    const added = await completeSignIn(await signedIn(member), pending(email), "code", { exchange: signedInAs(email, "refresh-old"), tester: works, checkDns: noDns });
    if (!added.ok) throw new Error(added.error);
    const [box] = await db.select().from(mailbox).where(eq(mailbox.id, added.mailboxId));
    let calls = 0;
    let sent = "";
    const rotating = (async (_url: string, init?: RequestInit) => {
      calls++;
      sent = String(init?.body);
      return Response.json({ access_token: "fresh-access", refresh_token: "refresh-new", expires_in: 3600 });
    }) as typeof fetch;
    expect(await mailboxAccessToken(box, rotating)).toBe("fresh-access");
    expect(await mailboxAccessToken(box, rotating)).toBe("fresh-access");
    expect(calls).toBe(1);
    expect(new URLSearchParams(sent).get("refresh_token")).toBe("refresh-old");
    const [stored] = await db.select().from(mailbox).where(eq(mailbox.id, box.id));
    expect(decryptSecret(stored.oauthRefreshToken ?? "", oauthAad(box.id))).toBe("refresh-new");

    forgetAccessToken(box.id);
    const revoked = (async () => Response.json({ error: "invalid_grant" }, { status: 400 })) as unknown as typeof fetch;
    await expect(mailboxAccessToken(stored, revoked)).rejects.toEqual(new MicrosoftError("oauth_expired"));
  });

  it("marks a mailbox whose sign-in cannot be renewed as needing a new sign-in", async () => {
    const email = `chk.${tag()}@firma-${tag()}.example`;
    const added = await completeSignIn(await signedIn(member), pending(email), "code", { exchange: signedInAs(email), tester: works, checkDns: noDns });
    if (!added.ok) throw new Error(added.error);
    // Without the Microsoft app nothing can be renewed (and no request leaves the test). clearSecret also
    // empties the 30-second key cache, which a direct delete would not.
    await clearSecret("microsoft_client_id", member);
    await clearSecret("microsoft_client_secret", member);
    try {
      forgetAccessToken(added.mailboxId);
      expect(await checkMailbox(added.mailboxId, works)).toEqual({ ok: true, status: "auth_failed", detail: "smtp_oauth_expired" });
    } finally {
      await setSecret("microsoft_client_id", "00000000-0000-0000-0000-0000000000aa", await signedIn(member));
      await setSecret("microsoft_client_secret", "db-test-client-secret-value", await signedIn(member));
    }
  });
});
