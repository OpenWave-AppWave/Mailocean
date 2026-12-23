import { and, eq, sql } from "drizzle-orm";
import { appSetting, contact, VERIFICATIONS } from "@/db/schema";
import { secret } from "@/lib/app-secrets";
import { blockedSql } from "@/lib/contacts";
import { db } from "@/lib/db";
import { readJson } from "@/lib/read-capped";

// Feature 025: address verification by MillionVerifier before mail goes out.

export type Verdict = (typeof VERIFICATIONS)[number];
export type VerifierError = "no_credits" | "invalid_key" | "unreachable" | "failed";
export type Verifier = (email: string) => Promise<Verdict | { error: VerifierError }>;

const STALE_MS = 90 * 86_400_000;
const NEW_CONTACT_DAYS = 7;
const PER_RUN = 300;
const LANES = 5;

/** MillionVerifier's real-time API; its own SMTP probe gives up after 10 s. The host is fixed. */
export function millionVerifier(key: string, f: typeof fetch = fetch): Verifier {
  return async (email) => {
    let body: { result?: unknown; error?: unknown } | null;
    try {
      const response = await f(`https://api.millionverifier.com/api/v3/?api=${encodeURIComponent(key)}&email=${encodeURIComponent(email)}&timeout=10`, {
        redirect: "error",
        signal: AbortSignal.timeout(20_000),
      });
      if (!response.ok) return { error: response.status === 401 || response.status === 403 ? "invalid_key" : "unreachable" };
      // A verdict is a few hundred bytes.
      body = (await readJson(response, 64_000).catch(() => null)) as typeof body;
    } catch {
      return { error: "unreachable" };
    }
    if (typeof body?.result === "string" && (VERIFICATIONS as readonly string[]).includes(body.result)) return body.result as Verdict;
    const message = typeof body?.error === "string" ? body.error.toLowerCase() : "";
    return { error: message.includes("credit") ? "no_credits" : message.includes("api") && message.includes("key") ? "invalid_key" : "failed" };
  };
}

/** The verifier when a key is saved in Integrations, else null (verification is off). */
export async function verifierFor(): Promise<Verifier | null> {
  const key = await secret("millionverifier");
  return key ? millionVerifier(key) : null;
}

/** Invalid and disposable addresses are marked invalid: they leave audiences and are never mailed. */
async function record(contactId: string, email: string, verdict: Verdict) {
  const bad = verdict === "invalid" || verdict === "disposable";
  await db
    .update(contact)
    .set({ verification: verdict, verifiedAt: new Date(), ...(bad && { emailStatus: "invalid" as const, updatedAt: new Date() }) })
    // The address may have been changed while it was checked.
    .where(and(eq(contact.id, contactId), eq(contact.email, email)));
  return !bad;
}

let lastError: VerifierError | null | undefined;
/** The latest service problem, shown in Integrations; written only when it changes. */
async function noteError(error: VerifierError | null) {
  if (error === lastError) return;
  lastError = error;
  if (error) {
    const value = JSON.stringify({ error, at: new Date().toISOString() });
    await db.insert(appSetting).values({ name: "verifier_error", value }).onConflictDoUpdate({ target: appSetting.name, set: { value, updatedAt: new Date() } });
  } else {
    await db.delete(appSetting).where(eq(appSetting.name, "verifier_error"));
  }
}

export async function verifierError(): Promise<{ error: VerifierError; at: string } | null> {
  const [row] = await db.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.name, "verifier_error"));
  return row ? JSON.parse(row.value) : null;
}

const due = sql`("contact"."verified_at" is null or "contact"."verified_at" < now() - make_interval(days => 90))`;

/**
 * Worker job: contacts added in the last 7 days and contacts waiting for their first campaign mail, unless checked in
 * the last 90 days. Five at a time, at most 300 per run; a missing key or empty account stops the run.
 */
export async function verifyPending(verifier?: Verifier | null, signal?: AbortSignal) {
  const verify = verifier === undefined ? await verifierFor() : verifier;
  if (!verify) return null;
  const rows = await db
    .select({ id: contact.id, email: contact.email })
    .from(contact)
    .where(
      and(
        eq(contact.emailStatus, "valid"),
        sql`not ${blockedSql}`,
        due,
        // Contacts added from outside cost a check only once a member put them in a campaign; those another app put there
        // are checked one by one before their first mail, within the day's sends. Newsletter subscribers cost nothing either.
        sql`(("contact"."created_by_id" is not null and "contact"."created_at" > now() - make_interval(days => ${NEW_CONTACT_DAYS}) and not exists (select 1 from subscription n where n.contact_id = "contact"."id")) or exists (select 1 from campaign_contact cc join campaign c on c.id = cc.campaign_id where cc.contact_id = "contact"."id" and cc.status = 'active' and cc.next_step = 0 and cc.origin_kind is distinct from 'connection' and c.status = 'active'))`,
      ),
    )
    .orderBy(sql`"contact"."created_at" desc`)
    .limit(PER_RUN);
  const summary = { checked: 0, invalid: 0, failed: 0 };
  let next = 0;
  let stop = false;
  const lane = async () => {
    while (next < rows.length && !stop && !signal?.aborted) {
      const row = rows[next++];
      const result = await verify(row.email);
      if (typeof result === "object") {
        summary.failed++;
        await noteError(result.error);
        // Every further call would fail the same way.
        if (result.error === "no_credits" || result.error === "invalid_key") stop = true;
        continue;
      }
      await noteError(null);
      summary.checked++;
      if (!(await record(row.id, row.email, result))) summary.invalid++;
    }
  };
  await Promise.all(Array.from({ length: LANES }, lane));
  return summary;
}

/**
 * Before a contact's first campaign mail: an address never checked (or checked over 90 days ago) is checked now.
 * False when it must not be mailed. A service problem lets the mail go (it is shown in Integrations): the domain
 * check already passed, and stopping every campaign on an empty account would be worse.
 */
export async function verifyBeforeSend(person: { id: string; email: string; verifiedAt: Date | null }, verifier?: Verifier | null) {
  if (person.verifiedAt && Date.now() - person.verifiedAt.getTime() < STALE_MS) return true;
  const verify = verifier === undefined ? await verifierFor() : verifier;
  if (!verify) return true;
  const result = await verify(person.email);
  if (typeof result === "object") {
    await noteError(result.error);
    return true;
  }
  await noteError(null);
  return record(person.id, person.email, result);
}
