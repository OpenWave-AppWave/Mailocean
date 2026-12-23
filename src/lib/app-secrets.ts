import { eq } from "drizzle-orm";
import { accountEvent, appSecret, appSetting, SECRET_NAMES, user } from "@/db/schema";
import { db } from "@/lib/db";
import { readJson } from "@/lib/read-capped";
import { decryptSecret, encryptSecret } from "@/lib/secrets";
import { type Allowed, type Result, type SignedIn, stillSignedIn } from "@/lib/team";

export { SECRET_NAMES };
export type SecretName = (typeof SECRET_NAMES)[number];

/** Environment variables read once (see importFromEnv) to move existing keys into the panel. */
export const SECRET_ENV: Record<SecretName, string> = {
  openai: "OPENAI_API_KEY",
  apify: "APIFY_TOKEN",
  apollo: "APOLLO_API_KEY",
  spamhaus: "SPAMHAUS_DQS_KEY",
  microsoft_client_id: "MICROSOFT_CLIENT_ID",
  microsoft_client_secret: "MICROSOFT_CLIENT_SECRET",
  millionverifier: "MILLIONVERIFIER_API_KEY",
};

// Provider names are the same in every language; they label history entries.
export const SECRET_LABEL: Record<SecretName, string> = {
  openai: "OpenAI",
  apify: "Apify",
  apollo: "Apollo",
  spamhaus: "Spamhaus DQS",
  microsoft_client_id: "Microsoft app ID",
  microsoft_client_secret: "Microsoft app secret",
  millionverifier: "MillionVerifier",
};
const aad = (name: SecretName) => `app_secret:${name}:value`;
// Web and worker are separate processes: a change made in the panel reaches the worker within this time.
const TTL_MS = 30_000;
const cache = new Map<SecretName, { value: string | undefined; at: number }>();
// Raised on every change, so a read that started before it cannot cache the old key afterwards.
const generation = new Map<SecretName, number>();
const changed = (name: SecretName) => {
  generation.set(name, (generation.get(name) ?? 0) + 1);
  cache.delete(name);
};

/** The key saved in the panel (the only source of service keys), or undefined. */
export async function secret(name: SecretName): Promise<string | undefined> {
  const hit = cache.get(name);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  const started = generation.get(name) ?? 0;
  const [row] = await db.select({ value: appSecret.value }).from(appSecret).where(eq(appSecret.name, name));
  let value: string | undefined;
  if (row) {
    try {
      value = decryptSecret(row.value, aad(name));
    } catch {
      // Its encryption key was removed from ENCRYPTION_KEYS: behave as if unset so pages still load and the
      // key can be saved again from the panel.
      console.error(`app secret ${name}: stored value cannot be decrypted`);
    }
  }
  if ((generation.get(name) ?? 0) === started) cache.set(name, { value, at: Date.now() });
  return value;
}

/** What the panel shows: whether each key is set, its last four characters and who changed it; never the key. */
export async function secretStatus() {
  const rows = await db
    .select({ name: appSecret.name, last4: appSecret.last4, updatedAt: appSecret.updatedAt, updatedBy: user.name })
    .from(appSecret)
    .leftJoin(user, eq(user.id, appSecret.updatedById));
  return SECRET_NAMES.map((name) => {
    const row = rows.find((r) => r.name === name);
    return {
      name,
      set: Boolean(row),
      last4: row?.last4 ?? null,
      updatedAt: row?.updatedAt ?? null,
      updatedBy: row?.updatedBy ?? null,
    };
  });
}

/** Saved keys that no longer open: their own key left `ENCRYPTION_KEYS`. Read now, not from the cache, which may be older than the key. */
export async function unreadableSecrets(): Promise<Set<SecretName>> {
  const rows = await db.select({ name: appSecret.name, value: appSecret.value }).from(appSecret);
  return new Set(
    rows.flatMap(({ name, value }) => {
      try {
        decryptSecret(value, aad(name));
        return [];
      } catch {
        return [name];
      }
    }),
  );
}

type Check = (value: string, f: typeof fetch) => Promise<"ok" | "invalid" | "unreachable">;

async function answer(f: typeof fetch, url: string, headers: Record<string, string>) {
  try {
    return await f(url, { headers, redirect: "error", signal: AbortSignal.timeout(10_000) });
  } catch {
    return null;
  }
}

const byStatus = (response: Response | null) => (!response ? "unreachable" : response.ok ? "ok" : response.status === 401 || response.status === 403 ? "invalid" : "unreachable");

/** One cheap, read-only call per provider to prove a key works before it is saved. Hosts are fixed. */
const CHECKS: Record<SecretName, Check> = {
  openai: async (v, f) => byStatus(await answer(f, "https://api.openai.com/v1/models", { Authorization: `Bearer ${v}` })),
  apify: async (v, f) => byStatus(await answer(f, "https://api.apify.com/v2/users/me", { Authorization: `Bearer ${v}` })),
  apollo: async (v, f) => {
    const response = await answer(f, "https://api.apollo.io/api/v1/auth/health", { "x-api-key": v, "Cache-Control": "no-cache" });
    if (!response || !response.ok) return byStatus(response);
    // Apollo answers 200 for any key and says whether it signed in.
    // Key checks answer a few hundred bytes.
    const body = (await readJson(response, 64_000).catch(() => null)) as { is_logged_in?: unknown } | null;
    return body?.is_logged_in === true ? "ok" : "invalid";
  },
  // Spamhaus DQS keys are only used in DNS names: check the shape, not a lookup.
  spamhaus: async (v) => (/^[a-z0-9]{20,40}$/.test(v) ? "ok" : "invalid"),
  // The Microsoft app is only proven by a sign-in (it needs a user); check the shapes Entra issues.
  microsoft_client_id: async (v) => (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v) ? "ok" : "invalid"),
  microsoft_client_secret: async (v) => (/^\S{20,200}$/.test(v) ? "ok" : "invalid"),
  // The credits call is free; an unknown key answers 200 with an error field.
  millionverifier: async (v, f) => {
    const response = await answer(f, `https://api.millionverifier.com/api/v3/credits?api=${encodeURIComponent(v)}`, {});
    if (!response || !response.ok) return byStatus(response);
    const body = (await readJson(response, 64_000).catch(() => null)) as { credits?: unknown } | null;
    return typeof body?.credits === "number" ? "ok" : "invalid";
  },
};

export const verifyKey = (name: SecretName, value: string, f: typeof fetch = fetch) => CHECKS[name](value, f);

/** Verifies a key with its provider and saves it encrypted. */
export async function setSecret(name: SecretName, value: string, by: SignedIn, f: typeof fetch = fetch, allowed: Allowed = (tx) => stillSignedIn(tx, by.id, by.sessionId)): Promise<Result> {
  const verdict = await verifyKey(name, value, f);
  if (verdict !== "ok") return { ok: false, error: verdict === "invalid" ? "key_invalid" : "key_unverified" };
  const row = { value: encryptSecret(value, aad(name)), last4: value.slice(-4), updatedById: by.id, updatedAt: new Date() };
  const saved = await db.transaction(async (tx) => {
    if (!(await allowed(tx))) return false;
    const [previous] = await tx.select({ last4: appSecret.last4 }).from(appSecret).where(eq(appSecret.name, name)).for("update");
    await tx
      .insert(appSecret)
      .values({ name, ...row })
      .onConflictDoUpdate({ target: appSecret.name, set: row });
    // Lasting trace in the team history (append-only), without the key.
    const detail = `${SECRET_LABEL[name]} ••••${row.last4}${previous ? ` ← ••••${previous.last4}` : ""}`;
    await tx.insert(accountEvent).values({ type: "api_key_saved", actorId: by.id, detail });
    return true;
  });
  if (!saved) return { ok: false, error: "unauthorized" };
  changed(name);
  return { ok: true };
}

/** Removes a key: the features that need it stop until a new one is saved. */
export async function clearSecret(name: SecretName, memberId: string): Promise<Result> {
  const removed = await db.transaction(async (tx) => {
    const [row] = await tx.delete(appSecret).where(eq(appSecret.name, name)).returning({ last4: appSecret.last4 });
    if (row) await tx.insert(accountEvent).values({ type: "api_key_removed", actorId: memberId, detail: `${SECRET_LABEL[name]} ••••${row.last4}` });
    return Boolean(row);
  });
  changed(name);
  return removed ? { ok: true } : { ok: false, error: "not_found" };
}

// ---- AI model (feature 017)

export const DEFAULT_MODEL = "gpt-6-luna";
/** What a model id may look like (also checked against the account's list and a test request when saved). */
export const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;
/** What a key may look like: one opaque token. */
export const KEY_SHAPE = /^\S{8,500}$/;
let modelCache: { value: string; at: number } | undefined;
let modelGeneration = 0;

/** The OpenAI model chosen in the panel, or the default. */
export async function aiModel(): Promise<string> {
  if (modelCache && Date.now() - modelCache.at < TTL_MS) return modelCache.value;
  const started = modelGeneration;
  const [row] = await db.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.name, "openai_model"));
  const value = row?.value ?? DEFAULT_MODEL;
  if (modelGeneration === started) modelCache = { value, at: Date.now() };
  return value;
}

export async function aiModelStatus() {
  const [row] = await db
    .select({ value: appSetting.value, updatedAt: appSetting.updatedAt, updatedBy: user.name })
    .from(appSetting)
    .leftJoin(user, eq(user.id, appSetting.updatedById))
    .where(eq(appSetting.name, "openai_model"));
  return { model: row?.value ?? DEFAULT_MODEL, updatedAt: row?.updatedAt ?? null, updatedBy: row?.updatedBy ?? null };
}

/** Saves the model (checked by the caller) and records the change in the team history. */
export async function setAiModel(model: string, memberId: string | null, allowed: Allowed = async () => true): Promise<boolean> {
  const saved = await db.transaction(async (tx) => {
    if (!(await allowed(tx))) return false;
    const [previous] = await tx.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.name, "openai_model")).for("update");
    const row = { value: model, updatedById: memberId, updatedAt: new Date() };
    await tx
      .insert(appSetting)
      .values({ name: "openai_model", ...row })
      .onConflictDoUpdate({ target: appSetting.name, set: row });
    await tx.insert(accountEvent).values({ type: "ai_model_changed", actorId: memberId, detail: `${model} ← ${previous?.value ?? DEFAULT_MODEL}` });
    return true;
  });
  modelGeneration++;
  modelCache = undefined;
  return saved;
}

// ---- One-time move of server settings into the panel (feature 017)

/**
 * At the worker's first start after feature 017, moves keys (and OPENAI_MODEL) that the server environment carries
 * into the panel, skipping any the panel already has. Runs once ever (marker `env_imported`): after that the
 * environment is never read for keys, so it cannot bring a removed key back. Returns what was moved.
 */
export async function importFromEnv(env: Record<string, string | undefined> = process.env) {
  const imported = await db.transaction(async (tx) => {
    const [first] = await tx.insert(appSetting).values({ name: "env_imported", value: new Date().toISOString() }).onConflictDoNothing().returning({ name: appSetting.name });
    if (!first) return [];
    const moved: string[] = [];
    for (const name of SECRET_NAMES) {
      const value = env[SECRET_ENV[name]]?.trim();
      if (!value) continue;
      // The same shape the panel accepts; a bad value is left behind (named, never shown) instead of stored.
      if (!KEY_SHAPE.test(value) || (name === "spamhaus" && (await verifyKey(name, value)) !== "ok")) {
        console.error(`not moved into the panel: ${SECRET_ENV[name]} has an invalid shape`);
        continue;
      }
      const last4 = value.slice(-4);
      const [row] = await tx.insert(appSecret).values({ name, value: encryptSecret(value, aad(name)), last4 }).onConflictDoNothing().returning({ name: appSecret.name });
      if (!row) continue;
      await tx.insert(accountEvent).values({ type: "api_key_saved", detail: `${SECRET_LABEL[name]} ••••${last4} ← env` });
      moved.push(name);
    }
    const model = env.OPENAI_MODEL?.trim();
    if (model && !MODEL_ID.test(model)) console.error("not moved into the panel: OPENAI_MODEL has an invalid shape");
    else if (model) {
      const [row] = await tx.insert(appSetting).values({ name: "openai_model", value: model }).onConflictDoNothing().returning({ name: appSetting.name });
      if (row) {
        await tx.insert(accountEvent).values({ type: "ai_model_changed", detail: `${model} ← env` });
        moved.push("openai_model");
      }
    }
    return moved;
  });
  for (const name of SECRET_NAMES) changed(name);
  modelGeneration++;
  modelCache = undefined;
  return imported;
}
