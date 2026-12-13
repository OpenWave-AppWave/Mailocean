import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { accountEvent, appSecret } from "@/db/schema";
import { clearSecret, secret, secretStatus, setSecret } from "@/lib/app-secrets";
import { db } from "@/lib/db";
import { decryptSecret } from "@/lib/secrets";
import { createMember } from "@/lib/team";

// Only the Spamhaus key is used here: other DB test files read whether Apify, Apollo or HubSpot are configured.
let member: string;
const ENV_KEY = "fromtheserverenvironment01";

beforeAll(async () => {
  const created = await createMember(`keys.${randomBytes(4).toString("hex")}@db-test.example`, "Keeper", "db-test-password-1234");
  if (!created.ok) throw new Error(created.error);
  member = created.userId;
  await db.delete(appSecret).where(eq(appSecret.name, "spamhaus"));
  process.env.SPAMHAUS_DQS_KEY = ENV_KEY;
});

afterAll(async () => {
  await db.delete(appSecret).where(eq(appSecret.name, "spamhaus"));
  delete process.env.SPAMHAUS_DQS_KEY;
  await db.$client.end();
});

describe("API keys saved in the panel", () => {
  it("override the environment, are stored encrypted for their name, and fall back when removed", async () => {
    expect(await secret("spamhaus")).toBe(ENV_KEY);
    expect((await secretStatus()).find((s) => s.name === "spamhaus")).toMatchObject({ source: "env", last4: null });

    expect(await setSecret("spamhaus", "not a key", member)).toEqual({ ok: false, error: "key_invalid" });
    const key = "panelkeyabcdefghijklmnwxyz";
    expect(await setSecret("spamhaus", key, member)).toEqual({ ok: true });
    expect(await secret("spamhaus")).toBe(key);
    expect((await secretStatus()).find((s) => s.name === "spamhaus")).toMatchObject({ source: "panel", envFallback: true, last4: "wxyz", updatedBy: "Keeper" });

    const [row] = await db.select().from(appSecret).where(eq(appSecret.name, "spamhaus"));
    expect(row.value).not.toContain(key);
    expect(decryptSecret(row.value, "app_secret:spamhaus:value")).toBe(key);
    // Bound to its name: the ciphertext cannot be moved to another key's row.
    expect(() => decryptSecret(row.value, "app_secret:openai:value")).toThrow();

    // A replacement and the removal are kept in the team history, with the last four characters only.
    expect(await setSecret("spamhaus", "secondpanelkeyabcdefgh1234", member)).toEqual({ ok: true });
    expect(await clearSecret("spamhaus", member)).toEqual({ ok: true });
    const events = await db.select({ type: accountEvent.type, detail: accountEvent.detail }).from(accountEvent).where(eq(accountEvent.actorId, member)).orderBy(accountEvent.createdAt);
    expect(events).toEqual([
      { type: "api_key_saved", detail: "Spamhaus DQS ••••wxyz" },
      { type: "api_key_saved", detail: "Spamhaus DQS ••••1234 ← ••••wxyz" },
      { type: "api_key_removed", detail: "Spamhaus DQS ••••1234" },
    ]);
    expect(await secret("spamhaus")).toBe(ENV_KEY);
    expect(await clearSecret("spamhaus", member)).toEqual({ ok: false, error: "not_found" });
  });
});
