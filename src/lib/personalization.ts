import { and, asc, count, desc, eq, gte, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { campaign, campaignContact, campaignList, contact, contactListMember, enrichment, enrichmentRun, PERSONALIZATION_SOURCES, personalization, product } from "@/db/schema";
import { DEFAULT_LINE_INSTRUCTION, type LineInput, type LineResult, writeOpeningLine } from "@/lib/ai-line";
import { apifyConfigured } from "@/lib/apify";
import { audienceWhere, getSequence } from "@/lib/campaigns";
import { toStorable } from "@/lib/contact-import";
import { blockedSql, coldSql } from "@/lib/contacts";
import { inTalksSql } from "@/lib/deals";
import { db } from "@/lib/db";
import { eachAlone } from "@/lib/each-alone";
import { APIFY_SOURCES, type EnrichmentDeps, ensureEnrichment, FRESH_DAYS, type PersonalizationSource, RETRY_FAILED_HOURS, runEnrichment, targetsOf } from "@/lib/enrichment";
import { aiLineUsage } from "@/lib/template";

type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };

const AI_PRICE = 0.001;
const PENDING_PER_TICK = 100;
const LINES_PER_TICK = 20;
const MAX_ATTEMPTS = 3;
export const PAGE_SIZE = 50;

const sourcesOf = (c: { personalizationSources: string[] }) =>
  c.personalizationSources.filter((s): s is PersonalizationSource => (PERSONALIZATION_SOURCES as readonly string[]).includes(s));

/** Sources stored for a line: the selected ones, plus posts when a LinkedIn source is on. */
const neededSources = (sources: PersonalizationSource[]) => (sources.some((s) => s.startsWith("linkedin_")) ? [...sources, "linkedin_posts" as const] : sources);

const firstMessage = (steps: Awaited<ReturnType<typeof getSequence>>) => steps[0]?.variants[0]?.body ?? "";

export async function campaignLineUsage(campaignId: string) {
  const steps = await getSequence(campaignId);
  return aiLineUsage(steps.flatMap((s) => s.variants.flatMap((v) => [v.subject, v.body])));
}

// ---- Settings, estimate, requests

export async function saveSettings(campaignId: string, input: { prompt: string | null; sources: PersonalizationSource[] }): Promise<Result> {
  const [current] = await db.select({ sources: campaign.personalizationSources }).from(campaign).where(eq(campaign.id, campaignId));
  if (!current) return { ok: false, error: "not_found" };
  const changed = [...current.sources].sort().join() !== [...input.sources].sort().join();
  await db
    .update(campaign)
    .set({
      personalizationPrompt: input.prompt ? toStorable(input.prompt) : null,
      personalizationSources: input.sources,
      // Other sources cost differently: contacts joining later wait for a new confirmed generation.
      ...(changed && { personalizationConfirmedAt: null }),
      updatedAt: new Date(),
    })
    .where(eq(campaign.id, campaignId));
  return { ok: true };
}

export type Scope = "missing" | "all";

/** Audience contacts a request would (re)generate: without a line, or every line not written by a member. */
function scopeWhere(campaignId: string, scope: Scope) {
  return scope === "missing"
    ? sql`not exists (select 1 from ${personalization} p where p.campaign_id = ${campaignId} and p.contact_id = "contact"."id")`
    : sql`not exists (select 1 from ${personalization} p where p.campaign_id = ${campaignId} and p.contact_id = "contact"."id" and p.set_by = 'member')`;
}

/** How many contacts and source lookups a request needs, and the most it can cost (fresh data is reused). */
export async function estimate(campaignId: string, scope: Scope) {
  const [c] = await db.select().from(campaign).where(eq(campaign.id, campaignId));
  if (!c) return null;
  const sources = sourcesOf(c);
  const people = await db
    .select({ id: contact.id, email: contact.email, website: contact.website, company: contact.company, customFields: contact.customFields })
    .from(contact)
    .where(and(audienceWhere(campaignId), scopeWhere(campaignId, scope)));
  const fresh = await db
    .select({ contactId: enrichment.contactId, source: enrichment.source })
    .from(enrichment)
    .where(
      and(
        // As `ensureEnrichment` reuses it: a lookup that failed is paid for again the next day.
        or(
          and(inArray(enrichment.status, ["ok", "empty"]), gte(enrichment.fetchedAt, sql`now() - make_interval(days => ${FRESH_DAYS})`)),
          and(eq(enrichment.status, "failed"), gte(enrichment.fetchedAt, sql`now() - make_interval(hours => ${RETRY_FAILED_HOURS})`)),
        ),
        sql`${enrichment.contactId} in (select "contact"."id" from ${contact} where ${audienceWhere(campaignId)})`,
      ),
    );
  const known = new Set(fresh.map((f) => `${f.contactId}:${f.source}`));
  const lookups: Record<string, number> = {};
  for (const person of people) {
    const t = targetsOf(person);
    const company = t.linkedinCompany ?? t.company;
    const posts = (sources.includes("linkedin_person") && t.linkedinPerson) || (sources.includes("linkedin_company") && company);
    const has = { website: t.website, linkedin_person: t.linkedinPerson, linkedin_company: company, google_maps: t.mapsQuery, linkedin_posts: posts };
    const reused = (source: string) => known.has(`${person.id}:${source}`);
    // Posts of another profile or company are fetched again, and which it is shows only once those are looked up.
    const samePosts = sources.every((source) => !source.startsWith("linkedin_") || !has[source] || reused(source));
    for (const source of neededSources(sources)) {
      if (has[source] && !(reused(source) && (source !== "linkedin_posts" || samePosts))) lookups[source] = (lookups[source] ?? 0) + 1;
    }
  }
  const maxUsd = Object.entries(lookups).reduce((sum, [source, n]) => sum + n * APIFY_SOURCES[source as keyof typeof APIFY_SOURCES].price, people.length * AI_PRICE);
  return { contacts: people.length, lookups, maxUsd: Math.ceil(maxUsd * 100) / 100, apify: await apifyConfigured() };
}

/** What the member saw when they agreed to pay. */
export type Confirmed = { contacts: number; maxUsd: number };

/** Queues lines: the missing ones, or all of them (lines written by a member stay), or one contact's line. */
export async function requestLines(campaignId: string, scope: Scope | { contactId: string; replaces?: string }, confirmed?: Confirmed): Promise<Result<{ queued: number }>> {
  const pending = { status: "pending" as const, line: null, setBy: null, error: null, attempts: 0, updatedAt: new Date() };
  if (typeof scope === "object") {
    const [inAudience] = await db.select({ id: contact.id }).from(contact).where(and(eq(contact.id, scope.contactId), audienceWhere(campaignId)));
    if (!inAudience) return { ok: false, error: "not_found" };
    const [current] = await db
      .insert(personalization)
      .values({ campaignId, contactId: scope.contactId, ...pending })
      // One that waits already is this one: asked for again, it would get all its paid tries anew. One written by hand goes
      // only when it is the one the member was asked about: somebody may have written another since.
      .onConflictDoUpdate({
        target: [personalization.campaignId, personalization.contactId],
        set: pending,
        setWhere: sql`${personalization.status} <> 'pending' and (${personalization.setBy} is distinct from 'member' or ${personalization.line} = ${scope.replaces ?? null})`,
      })
      .returning({ id: personalization.contactId });
    if (current) return { ok: true, queued: 1 };
    const [kept] = await db
      .select({ id: personalization.contactId })
      .from(personalization)
      .where(and(eq(personalization.campaignId, campaignId), eq(personalization.contactId, scope.contactId), eq(personalization.setBy, "member")));
    return kept ? { ok: false, error: "own_line" } : { ok: true, queued: 1 };
  }
  const now = confirmed && (await estimate(campaignId, scope));
  if (confirmed && (!now || now.contacts > confirmed.contacts || now.maxUsd > confirmed.maxUsd)) return { ok: false, error: "estimate_changed" };
  // The member saw the estimate and confirmed: contacts joining later may now get lines automatically.
  await db.update(campaign).set({ personalizationConfirmedAt: new Date() }).where(eq(campaign.id, campaignId));
  const inserted = await db.execute(
    sql`insert into ${personalization} (campaign_id, contact_id) select ${campaignId}::uuid, "contact"."id" from ${contact} where ${audienceWhere(campaignId)} on conflict do nothing`,
  );
  let queued = inserted.rowCount ?? 0;
  if (scope === "all") {
    const reset = await db
      .update(personalization)
      .set(pending)
      .where(and(eq(personalization.campaignId, campaignId), or(isNull(personalization.setBy), ne(personalization.setBy, "member")), ne(personalization.status, "pending")))
      .returning({ id: personalization.contactId });
    queued += reset.length;
  }
  return { ok: true, queued };
}

/** A member's line: one line of text, kept even when lines are regenerated for the whole campaign. */
export async function setLine(campaignId: string, contactId: string, text: string): Promise<Result> {
  const line = toStorable(text)
    .replace(/[\u0000-\u001f\u007f\u0085\u2028-\u202e\u2066-\u2069]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
  if (!line || line.length > 300) return { ok: false, error: "invalid_input" };
  const [inAudience] = await db.select({ id: contact.id }).from(contact).where(and(eq(contact.id, contactId), audienceWhere(campaignId)));
  if (!inAudience) return { ok: false, error: "not_found" };
  const values = { status: "ready" as const, line, setBy: "member" as const, error: null, attempts: 0, updatedAt: new Date() };
  await db
    .insert(personalization)
    .values({ campaignId, contactId, ...values })
    .onConflictDoUpdate({ target: [personalization.campaignId, personalization.contactId], set: values });
  return { ok: true };
}

export type LineFilter = "all" | "pending" | "failed" | "edited";

/** One page of the review table with progress counts and the sources that found something. */
export async function listLines(campaignId: string, filter: LineFilter, page: number) {
  const filterWhere = {
    all: undefined,
    pending: eq(personalization.status, "pending"),
    failed: eq(personalization.status, "failed"),
    edited: eq(personalization.setBy, "member"),
  }[filter];
  const where = and(eq(personalization.campaignId, campaignId), filterWhere);
  const [rows, [{ total }], counts, [audience], [spent]] = await Promise.all([
    db
      .select({
        contactId: contact.id,
        email: contact.email,
        firstName: contact.firstName,
        lastName: contact.lastName,
        company: contact.company,
        status: personalization.status,
        line: personalization.line,
        setBy: personalization.setBy,
        error: personalization.error,
      })
      .from(personalization)
      .innerJoin(contact, eq(contact.id, personalization.contactId))
      .where(where)
      .orderBy(desc(sql`${personalization.status} = 'failed'`), asc(contact.email))
      .limit(PAGE_SIZE)
      .offset(page * PAGE_SIZE),
    db.select({ total: count() }).from(personalization).where(where),
    db.select({ status: personalization.status, total: count() }).from(personalization).where(eq(personalization.campaignId, campaignId)).groupBy(personalization.status),
    db.select({ total: count() }).from(contact).where(audienceWhere(campaignId)),
    db
      .select({ usd: sql<number>`coalesce(sum(${enrichmentRun.costUsd}), 0)::float` })
      .from(enrichmentRun)
      .where(gte(enrichmentRun.startedAt, sql`now() - interval '30 days'`)),
  ]);
  const found = rows.length
    ? await db
        .select({ contactId: enrichment.contactId, source: enrichment.source })
        .from(enrichment)
        .where(and(inArray(enrichment.contactId, rows.map((r) => r.contactId)), eq(enrichment.status, "ok")))
    : [];
  return {
    rows: rows.map((r) => ({ ...r, sources: found.filter((f) => f.contactId === r.contactId).map((f) => f.source) })),
    total,
    counts: Object.fromEntries(counts.map((c) => [c.status, c.total])) as Partial<Record<"pending" | "ready" | "failed", number>>,
    audience: audience.total,
    spentUsd: spent.usd,
  };
}

// ---- The tick

export type Writer = (input: LineInput) => Promise<LineResult>;
export type PersonalizeDeps = EnrichmentDeps & { write?: Writer };

/**
 * One pass: contacts that joined running campaigns get a line requested; pending lines get their sources;
 * sources are fetched; lines whose sources have all answered are written (a few per pass).
 */
export async function personalizeTick(deps: PersonalizeDeps = {}) {
  await queueJoined();
  await dropUnreachable();
  const pending = await db
    .select({ p: personalization, c: campaign, person: contact })
    .from(personalization)
    .innerJoin(campaign, eq(campaign.id, personalization.campaignId))
    .innerJoin(contact, eq(contact.id, personalization.contactId))
    .where(eq(personalization.status, "pending"))
    .orderBy(asc(personalization.updatedAt))
    .limit(PENDING_PER_TICK);
  // Lines still waiting for their sources go to the back, so they never hold up the rest.
  if (pending.length) {
    await db
      .update(personalization)
      .set({ updatedAt: new Date() })
      .where(and(eq(personalization.status, "pending"), or(...pending.map((r) => and(eq(personalization.campaignId, r.p.campaignId), eq(personalization.contactId, r.p.contactId))))));
  }
  const byCampaign = new Map<string, typeof pending>();
  for (const row of pending) byCampaign.set(row.c.id, [...(byCampaign.get(row.c.id) ?? []), row]);
  await eachAlone("personalize: campaign sources", [...byCampaign.values()], (rows) => ensureEnrichment(rows.map((r) => r.person), sourcesOf(rows[0].c)));

  const enriched = await runEnrichment(deps);

  const data = pending.length
    ? await db.select().from(enrichment).where(inArray(enrichment.contactId, [...new Set(pending.map((r) => r.person.id))]))
    : [];
  const ready = pending.filter((row) =>
    neededSources(sourcesOf(row.c)).every((s) => ["ok", "empty", "failed"].includes(data.find((d) => d.contactId === row.person.id && d.source === s)?.status ?? "")),
  );
  const write = deps.write ?? writeOpeningLine;
  const context = new Map<string, Promise<{ template: string; product: LineInput["product"] }>>();
  const contextOf = (c: typeof campaign.$inferSelect) => {
    if (!context.has(c.id)) context.set(c.id, campaignContext(c));
    return context.get(c.id) as Promise<{ template: string; product: LineInput["product"] }>;
  };
  let written = 0;
  let failed = 0;
  const batch = ready.slice(0, LINES_PER_TICK);
  for (let i = 0; i < batch.length && !deps.signal?.aborted; i += 4) {
    await Promise.all(
      batch.slice(i, i + 4).map(async ({ p, c, person }) => {
        const sources = Object.fromEntries(
          data
            .filter((d) => d.contactId === person.id && d.status === "ok" && neededSources(sourcesOf(c)).includes(d.source as never))
            // Older Google Maps rows still hold review text written by strangers: it never reaches the AI.
            .map((d) => [d.source, d.data && Object.fromEntries(Object.entries(d.data).filter(([key]) => key !== "topReviews"))]),
        );
        const { template, product: prod } = await contextOf(c);
        const result: LineResult =
          Object.keys(sources).length === 0
            ? { ok: false, error: "no_data" }
            : await write({
                instruction: c.personalizationPrompt ?? DEFAULT_LINE_INSTRUCTION,
                template,
                product: prod,
                contact: { firstName: person.firstName, lastName: person.lastName, title: person.title, company: person.company },
                sources,
              });
        const where = and(eq(personalization.campaignId, p.campaignId), eq(personalization.contactId, p.contactId), eq(personalization.status, "pending"));
        if (result.ok) {
          await db.update(personalization).set({ status: "ready", line: result.value, setBy: "ai", error: null, updatedAt: new Date() }).where(where);
          written++;
          return;
        }
        const attempts = p.attempts + 1;
        // Nothing to write about or no AI account: trying again will not help.
        const final = result.error === "no_data" || result.error === "ai_not_configured" || attempts >= MAX_ATTEMPTS;
        await db
          .update(personalization)
          .set(final ? { status: "failed", error: result.error, attempts, updatedAt: new Date() } : { attempts, updatedAt: new Date() })
          .where(where);
        if (final) failed++;
      }),
    );
  }
  return { ...enriched, written, failed };
}

async function campaignContext(c: typeof campaign.$inferSelect) {
  const [steps, prod] = await Promise.all([
    getSequence(c.id),
    c.productId ? db.select({ name: product.name, description: product.description }).from(product).where(eq(product.id, c.productId)) : Promise.resolve([]),
  ]);
  return { template: firstMessage(steps), product: prod[0] ?? null };
}

/** Contacts that joined a running campaign after the lines were generated get theirs too. */
async function queueJoined() {
  // Only after a confirmed generation: adding {{aiLine}} to a running campaign must not start paid lookups by itself.
  const active = await db
    .select({ id: campaign.id })
    .from(campaign)
    .where(and(eq(campaign.status, "active"), isNotNull(campaign.personalizationConfirmedAt)));
  await eachAlone("personalize: joined contacts", active, async ({ id }) => {
    if ((await campaignLineUsage(id)) === "none") return;
    await db.execute(
      sql`insert into ${personalization} (campaign_id, contact_id) select cc.campaign_id, cc.contact_id from ${campaignContact} cc where cc.campaign_id = ${id} and cc.status = 'active' on conflict do nothing`,
    );
  });
}

/** Waiting lines of contacts who were blocked, became invalid, are in talks with sales or left the campaign's lists: nothing more is fetched for them. */
async function dropUnreachable() {
  await db.execute(
    sql`delete from ${personalization} p using ${contact} where "contact"."id" = p.contact_id and p.status = 'pending' and ("contact"."email_status" <> 'valid' or ${blockedSql} or not ${coldSql} or ${inTalksSql} or not exists (select 1 from ${contactListMember} m join ${campaignList} cl on cl.list_id = m.list_id where m.contact_id = p.contact_id and cl.campaign_id = p.campaign_id) and not exists (select 1 from ${campaignContact} cc where cc.contact_id = p.contact_id and cc.campaign_id = p.campaign_id and cc.origin_kind = 'connection'))`,
  );
  // Lookups nobody waits for any more (line dropped, written by a member, campaign deleted) are not paid for.
  await db.execute(
    sql`delete from ${enrichment} e where e.status = 'queued' and not exists (select 1 from ${personalization} p where p.contact_id = e.contact_id and p.status = 'pending')`,
  );
}
