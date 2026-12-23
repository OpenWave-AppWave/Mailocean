import { randomBytes } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { accountEvent, appSecret, appSetting } from "@/db/schema";
import { aiModel, clearSecret, DEFAULT_MODEL, importFromEnv, secret, secretStatus, setAiModel, setSecret, unreadableSecrets } from "@/lib/app-secrets";
import { db } from "@/lib/db";
import { decryptSecret } from "@/lib/secrets";
import { createMember } from "@/lib/team";
import { signedIn } from "@/test/signed-in";

// Only the Spamhaus key and the model change here: other DB test files read whether Apify or Apollo are
// configured, and inject their AI. The shared database is put back as it was afterwards.
let member: string;
let savedModel: { value: string } | undefined;
let marker: { value: string } | undefined;

beforeAll(async () => {
  const created = await createMember(`keys.${randomBytes(4).toString("hex")}@db-test.example`, "Keeper", "db-test-password-1234");
  if (!created.ok) throw new Error(created.error);
  member = created.userId;
  [savedModel] = await db.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.name, "openai_model"));
  [marker] = await db.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.name, "env_imported"));
  await db.delete(appSecret).where(eq(appSecret.name, "spamhaus"));
});

afterAll(async () => {
  await db.delete(appSecret).where(eq(appSecret.name, "spamhaus"));
  await db.delete(appSetting).where(inArray(appSetting.name, ["openai_model", "env_imported"]));
  if (savedModel) await db.insert(appSetting).values({ name: "openai_model", value: savedModel.value });
  if (marker) await db.insert(appSetting).values({ name: "env_imported", value: marker.value });
  await db.$client.end();
});

describe("API keys", () => {
  it("come only from the panel, are stored encrypted for their name and stop working when removed", async () => {
    process.env.SPAMHAUS_DQS_KEY = "fromtheserverenvironment01";
    // The environment is never a fallback.
    expect(await secret("spamhaus")).toBeUndefined();
    delete process.env.SPAMHAUS_DQS_KEY;
    expect((await secretStatus()).find((s) => s.name === "spamhaus")).toMatchObject({ set: false, last4: null });

    expect(await setSecret("spamhaus", "not a key", await signedIn(member))).toEqual({ ok: false, error: "key_invalid" });
    const key = "panelkeyabcdefghijklmnwxyz";
    expect(await setSecret("spamhaus", key, await signedIn(member))).toEqual({ ok: true });
    expect(await secret("spamhaus")).toBe(key);
    expect((await secretStatus()).find((s) => s.name === "spamhaus")).toMatchObject({ set: true, last4: "wxyz", updatedBy: "Keeper" });

    const [row] = await db.select().from(appSecret).where(eq(appSecret.name, "spamhaus"));
    expect(row.value).not.toContain(key);
    expect(decryptSecret(row.value, "app_secret:spamhaus:value")).toBe(key);
    // Bound to its name: the ciphertext cannot be moved to another key's row.
    expect(() => decryptSecret(row.value, "app_secret:openai:value")).toThrow();
    // Saved, yet it does not open any more: the panel says so.
    expect((await unreadableSecrets()).has("spamhaus")).toBe(false);
    await db.update(appSecret).set({ value: `${row.value.slice(0, -4)}AAAA` }).where(eq(appSecret.name, "spamhaus"));
    expect((await unreadableSecrets()).has("spamhaus")).toBe(true);
    await db.update(appSecret).set({ value: row.value }).where(eq(appSecret.name, "spamhaus"));

    // A replacement and the removal are kept in the team history, with the last four characters only.
    expect(await setSecret("spamhaus", "secondpanelkeyabcdefgh1234", await signedIn(member))).toEqual({ ok: true });
    expect(await clearSecret("spamhaus", member)).toEqual({ ok: true });
    const events = await db.select({ type: accountEvent.type, detail: accountEvent.detail }).from(accountEvent).where(eq(accountEvent.actorId, member)).orderBy(accountEvent.createdAt);
    expect(events).toEqual([
      { type: "api_key_saved", detail: "Spamhaus DQS ••••wxyz" },
      { type: "api_key_saved", detail: "Spamhaus DQS ••••1234 ← ••••wxyz" },
      { type: "api_key_removed", detail: "Spamhaus DQS ••••1234" },
    ]);
    expect(await secret("spamhaus")).toBeUndefined();
    expect(await clearSecret("spamhaus", member)).toEqual({ ok: false, error: "not_found" });
  });

  it("move from the server environment into the panel once, without replacing what the panel has", async () => {
    await db.delete(appSetting).where(inArray(appSetting.name, ["openai_model", "env_imported"]));
    expect(await aiModel()).toBe(DEFAULT_MODEL);

    const env = { SPAMHAUS_DQS_KEY: " importedfromenvabcdef9876 ", OPENAI_MODEL: "gpt-imported" };
    expect(await importFromEnv(env)).toEqual(["spamhaus", "openai_model"]);
    expect(await secret("spamhaus")).toBe("importedfromenvabcdef9876");
    expect(await aiModel()).toBe("gpt-imported");
    const [imported] = await db.select({ actor: accountEvent.actorId }).from(accountEvent).where(eq(accountEvent.detail, "Spamhaus DQS ••••9876 ← env"));
    expect(imported).toEqual({ actor: null });

    // Never again: a removed key stays removed even though the environment still has it.
    await clearSecret("spamhaus", member);
    expect(await importFromEnv(env)).toEqual([]);
    expect(await secret("spamhaus")).toBeUndefined();
  });
});

describe("AI model", () => {
  it("is switched from the panel and the change is recorded", async () => {
    await setAiModel("gpt-chosen", member);
    expect(await aiModel()).toBe("gpt-chosen");
    const [event] = await db.select({ detail: accountEvent.detail }).from(accountEvent).where(and(eq(accountEvent.actorId, member), eq(accountEvent.type, "ai_model_changed")));
    expect(event?.detail).toMatch(/^gpt-chosen ← /);
  });
});
