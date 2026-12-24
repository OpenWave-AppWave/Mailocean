import { and, count, desc, eq, gt, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { accountEvent, apiKey, brand, user } from "@/db/schema";
import { db, type Tx } from "@/lib/db";
import { dropQueued, holdBrandOf } from "@/lib/mailing/queue";
import { endSignupsOf, signupsOf } from "@/lib/mailing/subscriptions";
import { bearerKey, createApiKey, hashApiKey, isKeyFor } from "@/lib/ocean/api-key";
import type { Principal } from "@/lib/ocean/rest";
import { actorIsActive, type Allowed, type Result, stillSignedIn } from "@/lib/team";

/** Scopes a member can give a key. `replies:read` is MailOcean's own: the text people wrote back. */
export const KEY_SCOPES = ["read", "pii:read", "replies:read", "write", "mcp", "mail:send"] as const;
/** Sends the transactional mail of one brand and opens nothing else, so it can live on a website's server. */
export const MAIL_SCOPE = "mail:send";
const sendsMail = (list: readonly string[]) => list.length === 1 && list[0] === MAIL_SCOPE;
export const KEY_DAYS = [30, 90, 365] as const;
const USED_EVERY_MS = 60_000;

const keyInput = z.object({
  name: z.string().trim().min(1).max(60).regex(/^[^\p{Cc}]+$/u),
  scopes: z.array(z.enum(KEY_SCOPES)).refine(
    // For a tool, for an AI assistant or for sending, never two of them. A reply's text is personal data, so it needs both permissions.
    (list) => new Set(list).size === list.length && (sendsMail(list) || (!list.includes(MAIL_SCOPE) && (isKeyFor("mcp", list) || (isKeyFor("api", list) && (!list.includes("replies:read") || list.includes("pii:read")))))),
  ),
  /** Whose mail it sends. */
  brandId: z.uuid().nullable().default(null),
  /** Null: never expires. */
  days: z.union(KEY_DAYS.map((d) => z.literal(d))).nullable(),
}).refine((key) => sendsMail(key.scopes) === (key.brandId !== null));
export type KeyInput = z.input<typeof keyInput>;

const working = (now: Date) => and(isNull(apiKey.revokedAt), or(isNull(apiKey.expiresAt), gt(apiKey.expiresAt, now)));

/** Whether the key still works, held until the transaction that writes with it ends: a revoked key changes nothing more. */
export async function keyStillWorks(tx: Tx, id: string): Promise<boolean> {
  const [row] = await tx.select({ id: apiKey.id }).from(apiKey).innerJoin(user, and(eq(user.id, apiKey.createdById), isNull(user.deactivatedAt))).where(and(eq(apiKey.id, id), working(new Date()))).for("share", { of: apiKey });
  return Boolean(row);
}

/** Makes a key. The key itself is in this answer only. */
export async function createKey(memberId: string, sessionId: string, input: unknown, allowed: Allowed = (tx) => stillSignedIn(tx, memberId, sessionId)): Promise<Result<{ key: string }>> {
  const parsed = keyInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues.some((i) => i.path[0] === "name") ? "key_name_invalid" : "invalid_key_options" };
  const { name, scopes, days, brandId } = parsed.data;
  const made = createApiKey("mailocean");
  return db.transaction(async (tx) => {
    if (!(await allowed(tx))) return { ok: false, error: "unauthorized" };
    const [owner] = brandId ? await tx.select({ name: brand.name }).from(brand).where(eq(brand.id, brandId)).for("share") : [];
    if (brandId && !owner) return { ok: false, error: "invalid_key_options" };
    await tx.insert(apiKey).values({ name, scopes, brandId, hash: made.hash, last4: made.last4, createdById: memberId, expiresAt: days && new Date(Date.now() + days * 86_400_000) });
    // What the key could do stays readable after it is revoked.
    const detail = `${name} ••••${made.last4} (${scopes.join(", ")}${owner ? `: ${owner.name}` : ""}; ${days ? `${days} d` : "∞"})`;
    await tx.insert(accountEvent).values({ type: "api_key_created", actorId: memberId, detail });
    return { ok: true, key: made.key };
  });
}

/**
 * Any member can revoke any key; it stops working at once. `endSignups`: somebody else had it, so the newsletters of those it
 * signed up end as well, unless they confirmed it themselves.
 */
export async function revokeKey(memberId: string, id: string, endSignups = false): Promise<Result> {
  if (!z.uuid().safeParse(id).success) return { ok: false, error: "not_found" };
  return db.transaction(async (tx) => {
    if (!(await actorIsActive(tx, memberId))) return { ok: false, error: "unauthorized" };
    await holdBrandOf(tx, id);
    const [row] = await tx
      .update(apiKey)
      .set({ revokedAt: new Date() })
      .where(and(eq(apiKey.id, id), isNull(apiKey.revokedAt)))
      .returning({ name: apiKey.name, last4: apiKey.last4, owner: sql<string | null>`(select u.name from ${user} u where u.id = "api_key"."created_by_id")` });
    if (!row) return { ok: false, error: "not_found" };
    await dropQueued(tx, [id]);
    if (endSignups) await endSignupsOf(tx, id);
    await tx.insert(accountEvent).values({ type: "api_key_revoked", actorId: memberId, detail: `${row.name} ••••${row.last4}${row.owner ? ` (${row.owner})` : ""}` });
    return { ok: true };
  });
}

/** Keys that were not revoked, newest first (expired ones too, so a stopped integration explains itself). */
export async function listKeys(now = new Date()) {
  const rows = await db
    .select({ id: apiKey.id, name: apiKey.name, scopes: apiKey.scopes, last4: apiKey.last4, createdAt: apiKey.createdAt, expiresAt: apiKey.expiresAt, lastUsedAt: apiKey.lastUsedAt, createdBy: user.name, brand: brand.name, signups: signupsOf })
    .from(apiKey)
    .leftJoin(brand, eq(brand.id, apiKey.brandId))
    .leftJoin(user, eq(user.id, apiKey.createdById))
    .where(isNull(apiKey.revokedAt))
    .orderBy(desc(apiKey.createdAt));
  return rows.map((r) => ({ ...r, expired: r.expiresAt !== null && r.expiresAt <= now }));
}
export type KeyRow = Awaited<ReturnType<typeof listKeys>>[number];

/** How many keys a member made that still work. */
export async function workingKeys(memberId: string, now = new Date()) {
  const [row] = await db.select({ total: count() }).from(apiKey).where(and(eq(apiKey.createdById, memberId), working(now)));
  return row.total;
}

/** The key a request carries, if it works right now: not revoked, not expired, its creator still an active member. */
export async function authenticateKey(request: Request, now = new Date()): Promise<Principal | null> {
  const key = bearerKey(request.headers, "mailocean");
  if (!key) return null;
  const [row] = await db
    .select({ id: apiKey.id, name: apiKey.name, scopes: apiKey.scopes, lastUsedAt: apiKey.lastUsedAt })
    .from(apiKey)
    .innerJoin(user, and(eq(user.id, apiKey.createdById), isNull(user.deactivatedAt)))
    .where(and(eq(apiKey.hash, hashApiKey(key)), working(now)));
  if (!row) return null;
  // Once a minute is enough to tell a used key from a forgotten one.
  if (!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() > USED_EVERY_MS) await db.update(apiKey).set({ lastUsedAt: now }).where(eq(apiKey.id, row.id));
  return { id: row.id, name: row.name, scopes: row.scopes };
}
