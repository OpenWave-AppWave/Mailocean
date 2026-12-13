import { eq } from "drizzle-orm";
import { accountEvent, appSecret, SECRET_NAMES, user } from "@/db/schema";
import { db } from "@/lib/db";
import { decryptSecret, encryptSecret } from "@/lib/secrets";
import type { Result } from "@/lib/team";

export { SECRET_NAMES };
export type SecretName = (typeof SECRET_NAMES)[number];

/** The environment variable each key falls back to when none is saved in the panel. */
export const SECRET_ENV: Record<SecretName, string> = {
  openai: "OPENAI_API_KEY",
  apify: "APIFY_TOKEN",
  apollo: "APOLLO_API_KEY",
  hubspot: "HUBSPOT_TOKEN",
  spamhaus: "SPAMHAUS_DQS_KEY",
};

// Provider names are the same in every language; they label history entries.
const LABEL: Record<SecretName, string> = { openai: "OpenAI", apify: "Apify", apollo: "Apollo", hubspot: "HubSpot", spamhaus: "Spamhaus DQS" };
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

const fromEnv = (name: SecretName) => process.env[SECRET_ENV[name]] || undefined;

/** The key to use: the one saved in the panel, otherwise the server's environment variable. */
export async function secret(name: SecretName): Promise<string | undefined> {
  const hit = cache.get(name);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  const started = generation.get(name) ?? 0;
  const [row] = await db.select({ value: appSecret.value }).from(appSecret).where(eq(appSecret.name, name));
  let value = row ? undefined : fromEnv(name);
  if (row) {
    try {
      value = decryptSecret(row.value, aad(name));
    } catch {
      // Its encryption key was removed from ENCRYPTION_KEYS: behave as if unset so pages still load and the
      // key can be saved again from the panel.
      console.error(`app secret ${name}: stored value cannot be decrypted`);
      value = fromEnv(name);
    }
  }
  if ((generation.get(name) ?? 0) === started) cache.set(name, { value, at: Date.now() });
  return value;
}

/** What the panel shows: where each key comes from and the last four characters, never the key. */
export async function secretStatus() {
  const rows = await db
    .select({ name: appSecret.name, last4: appSecret.last4, updatedAt: appSecret.updatedAt, updatedBy: user.name })
    .from(appSecret)
    .leftJoin(user, eq(user.id, appSecret.updatedById));
  return SECRET_NAMES.map((name) => {
    const row = rows.find((r) => r.name === name);
    return {
      name,
      source: row ? ("panel" as const) : process.env[SECRET_ENV[name]] ? ("env" as const) : ("none" as const),
      envFallback: Boolean(process.env[SECRET_ENV[name]]),
      last4: row?.last4 ?? null,
      updatedAt: row?.updatedAt ?? null,
      updatedBy: row?.updatedBy ?? null,
    };
  });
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
  hubspot: async (v, f) => byStatus(await answer(f, "https://api.hubapi.com/crm/v3/owners?limit=1", { Authorization: `Bearer ${v}` })),
  apollo: async (v, f) => {
    const response = await answer(f, "https://api.apollo.io/api/v1/auth/health", { "x-api-key": v, "Cache-Control": "no-cache" });
    if (!response || !response.ok) return byStatus(response);
    // Apollo answers 200 for any key and says whether it signed in.
    const body = (await response.json().catch(() => null)) as { is_logged_in?: unknown } | null;
    return body?.is_logged_in === true ? "ok" : "invalid";
  },
  // Spamhaus DQS keys are only used in DNS names: check the shape, not a lookup.
  spamhaus: async (v) => (/^[a-z0-9]{20,40}$/.test(v) ? "ok" : "invalid"),
};

export const verifyKey = (name: SecretName, value: string, f: typeof fetch = fetch) => CHECKS[name](value, f);

/** Verifies a key with its provider and saves it encrypted; it then replaces the environment variable. */
export async function setSecret(name: SecretName, value: string, memberId: string, f: typeof fetch = fetch): Promise<Result> {
  const verdict = await verifyKey(name, value, f);
  if (verdict !== "ok") return { ok: false, error: verdict === "invalid" ? "key_invalid" : "key_unverified" };
  const row = { value: encryptSecret(value, aad(name)), last4: value.slice(-4), updatedById: memberId, updatedAt: new Date() };
  await db.transaction(async (tx) => {
    const [previous] = await tx.select({ last4: appSecret.last4 }).from(appSecret).where(eq(appSecret.name, name)).for("update");
    await tx
      .insert(appSecret)
      .values({ name, ...row })
      .onConflictDoUpdate({ target: appSecret.name, set: row });
    // Lasting trace in the team history (append-only), without the key.
    const detail = `${LABEL[name]} ••••${row.last4}${previous ? ` ← ••••${previous.last4}` : ""}`;
    await tx.insert(accountEvent).values({ type: "api_key_saved", actorId: memberId, detail });
  });
  changed(name);
  return { ok: true };
}

/** Removes a key saved in the panel; the environment variable, if any, applies again. */
export async function clearSecret(name: SecretName, memberId: string): Promise<Result> {
  const removed = await db.transaction(async (tx) => {
    const [row] = await tx.delete(appSecret).where(eq(appSecret.name, name)).returning({ last4: appSecret.last4 });
    if (row) await tx.insert(accountEvent).values({ type: "api_key_removed", actorId: memberId, detail: `${LABEL[name]} ••••${row.last4}` });
    return Boolean(row);
  });
  changed(name);
  return removed ? { ok: true } : { ok: false, error: "not_found" };
}
