import { and, eq, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { contact, ENRICHMENT_SOURCES, enrichment, enrichmentRun, type PERSONALIZATION_SOURCES } from "@/db/schema";
import { type ApifyClient, apifyClient, apifyConfigured, ApifyError, TERMINAL_STATUSES } from "@/lib/apify";
import { toStorable } from "@/lib/contact-import";
import { db } from "@/lib/db";
import { normalized } from "@/lib/ocean/normalized";
import { isFreeMailDomain } from "@/lib/reply-parse";
import { fetchPage } from "@/lib/web-fetch";

export type EnrichmentSource = (typeof ENRICHMENT_SOURCES)[number];
export type PersonalizationSource = (typeof PERSONALIZATION_SOURCES)[number];
type ContactRow = typeof contact.$inferSelect;

export const FRESH_DAYS = 30;
export const RETRY_FAILED_HOURS = 24;
const RUN_STALE_MS = 30 * 60_000;
// Own fetch gives at least this much text, or the page goes to the browser crawler.
const MIN_TEXT = 200;
const WEBSITE_FETCHES_PER_TICK = 25;

// ---- Targets

export type Targets = { website: string | null; linkedinPerson: string | null; linkedinCompany: string | null; company: string | null; mapsQuery: string | null };

const PERSON_URL = /linkedin\.com\/in\/([A-Za-z0-9_%-]{2,100})/i;
const COMPANY_URL = /linkedin\.com\/company\/([A-Za-z0-9_%-]{2,100})/i;
const CITY_KEYS = new Set(["city", "miasto", "miejscowosc", "town"]);

/** The name in a LinkedIn address; null when, decoded, it is no name: a mark of an address, a space, a control character. */
const slug = (raw: string) => {
  try {
    const name = decodeURIComponent(raw).toLowerCase();
    return /^[\p{L}\p{M}\p{N}\p{P}\p{S}]+$/u.test(name) && !/[/?#%\\]/.test(name) ? name : null;
  } catch {
    return null;
  }
};
const normalizeKey = (key: string) =>
  normalized(key, "NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/ł/g, "l")
    .toLowerCase()
    .replace(/[^a-z]/g, "");

/** Homepage URL from the website field, or from the email domain when it is a company domain. */
function websiteOf(person: Pick<ContactRow, "website" | "email">) {
  const raw = person.website?.trim();
  if (raw) {
    try {
      const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
      if ((url.protocol === "https:" || url.protocol === "http:") && url.hostname.includes(".")) return `${url.protocol}//${url.hostname}/`;
    } catch {
      // Not a URL: fall back to the email domain.
    }
  }
  const domain = person.email.split("@")[1]?.toLowerCase();
  return domain && !isFreeMailDomain(domain) ? `https://${domain}/` : null;
}

/** The city a contact has under any of its usual names. */
export const cityOf = (fields: Record<string, string>) => Object.entries(fields).find(([k, v]) => CITY_KEYS.has(normalizeKey(k)) && v.trim())?.[1].trim();

/** What each source is asked for: LinkedIn URLs come from any custom field (one called "linkedin" first), the city from a city/miasto field. */
export function targetsOf(person: Pick<ContactRow, "website" | "email" | "company" | "customFields">): Targets {
  const { linkedin, ...rest } = person.customFields;
  const values = [linkedin ?? "", ...Object.values(rest)];
  const personMatch = values.map((v) => PERSON_URL.exec(v)).find(Boolean);
  const companyMatch = values.map((v) => COMPANY_URL.exec(v)).find(Boolean);
  const company = person.company?.trim() || null;
  const city = cityOf(person.customFields);
  return {
    website: websiteOf(person),
    linkedinPerson: personMatch ? slug(personMatch[1]) : null,
    linkedinCompany: companyMatch ? slug(companyMatch[1]) : null,
    company,
    mapsQuery: company ? (city ? `${company} ${city}` : company).slice(0, 200) : null,
  };
}

/** The stored target of a source, or null when the contact gives the source nothing to look for. */
function targetFor(source: Exclude<EnrichmentSource, "linkedin_posts">, t: Targets) {
  switch (source) {
    case "website":
      return t.website;
    case "linkedin_person":
      return t.linkedinPerson;
    case "linkedin_company":
      return t.linkedinCompany ?? (t.company ? `name:${t.company.slice(0, 200)}` : null);
    case "google_maps":
      return t.mapsQuery;
  }
}

// ---- Apify sources: input for a batch of targets, and the compact data each item gives its targets

// Postgres jsonb refuses NUL and lone surrogates (a cut emoji): every stored string goes through toStorable.
const str = (v: unknown, max: number) => (typeof v === "string" ? toStorable(v.trim().slice(0, max)) : undefined);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** Company names compared without legal forms and punctuation ("ACME Sp. z o.o." = "Acme"). */
export const normalizeCompany = (name: string) =>
  normalized(name.toLowerCase(), "NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\b(sp\.? ?z ?o\.? ?o\.?|spolka z ograniczona odpowiedzialnoscia|s\.? ?a\.?|sp\.? ?k\.?|sp\.? ?j\.?|ltd|llc|inc|gmbh|plc)\b/g, "")
    .replace(/[^a-z0-9]/g, "");

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
};

type ApifySpec = {
  actor: string;
  /** Maximum USD per target, for the estimate and the run's spend cap. */
  price: number;
  minCap: number;
  memoryMb: number;
  timeoutSecs: number;
  batch: number;
  input(targets: string[]): object;
  collect(items: unknown[], targets: string[]): Map<string, Record<string, unknown>>;
};

export const APIFY_SOURCES: Record<EnrichmentSource, ApifySpec> = {
  website: {
    actor: "apify/website-content-crawler",
    price: 0.005,
    minCap: 0.1,
    memoryMb: 4096,
    timeoutSecs: 300,
    batch: 10,
    input: (targets) => ({
      startUrls: targets.map((url) => ({ url })),
      crawlerType: "playwright:firefox",
      maxCrawlDepth: 0,
      maxCrawlPages: targets.length,
      maxResults: targets.length,
      useSitemaps: false,
      removeCookieWarnings: true,
      saveMarkdown: false,
      proxyConfiguration: { useApifyProxy: true },
    }),
    collect(items, targets) {
      const out = new Map<string, Record<string, unknown>>();
      for (const item of items.map(obj)) {
        const meta = obj(item.metadata);
        const host = hostOf(String(item.url ?? obj(item.crawl).loadedUrl ?? ""));
        const target = targets.find((t) => hostOf(t) === host);
        const text = str(item.text, 4000);
        if (target && text) out.set(target, { title: str(meta.title, 200), description: str(meta.description, 500), text });
      }
      return out;
    },
  },
  linkedin_person: {
    actor: "harvestapi/linkedin-profile-scraper",
    price: 0.004,
    minCap: 0.05,
    memoryMb: 512,
    timeoutSecs: 600,
    batch: 25,
    input: (targets) => ({ profileScraperMode: "Profile details no email ($4 per 1k)", queries: targets.map((s) => `https://www.linkedin.com/in/${s}`) }),
    collect(items, targets) {
      const out = new Map<string, Record<string, unknown>>();
      for (const item of items.map(obj)) {
        const id = String(obj(item.query).publicIdentifier ?? item.publicIdentifier ?? "").toLowerCase();
        if (!targets.includes(id)) continue;
        const experience = arr(item.experience).map(obj)[0] ?? {};
        out.set(id, {
          headline: str(item.headline, 300),
          about: str(item.about, 1500),
          position: str(experience.position, 200),
          company: str(arr(item.currentPosition).map(obj)[0]?.companyName ?? experience.companyName, 200),
          location: str(obj(item.location).linkedinText, 200),
        });
      }
      return out;
    },
  },
  linkedin_company: {
    actor: "harvestapi/linkedin-company",
    price: 0.004,
    minCap: 0.05,
    memoryMb: 512,
    timeoutSecs: 600,
    batch: 25,
    input: (targets) => ({
      companies: targets.filter((t) => !t.startsWith("name:")).map((s) => `https://www.linkedin.com/company/${s}`),
      searches: targets.filter((t) => t.startsWith("name:")).map((t) => t.slice(5)),
    }),
    collect(items, targets) {
      const out = new Map<string, Record<string, unknown>>();
      for (const item of items.map(obj)) {
        const universalName = String(item.universalName ?? "").toLowerCase();
        const name = normalizeCompany(str(item.name, 200) ?? "");
        const target = targets.find((t) => (t.startsWith("name:") ? name !== "" && normalizeCompany(t.slice(5)) === name : t === universalName));
        if (!target) continue;
        out.set(target, {
          universalName: str(universalName, 200),
          name: str(item.name, 200),
          tagline: str(item.tagline, 300),
          description: str(item.description, 1500),
          industries: arr(item.industries).slice(0, 5).map((v) => str(v, 100)),
          specialities: arr(item.specialities).slice(0, 10).map((v) => str(v, 100)),
          employees: num(item.employeeCount),
          founded: num(obj(item.foundedOn).year),
        });
      }
      return out;
    },
  },
  linkedin_posts: {
    actor: "harvestapi/linkedin-profile-posts",
    // Three posts for the person and three for the company.
    price: 0.013,
    minCap: 0.05,
    memoryMb: 512,
    timeoutSecs: 600,
    batch: 25,
    input: (targets) => ({
      targetUrls: [...new Set(targets.flatMap((t) => t.split(" ")))].map((p) => `https://www.linkedin.com/${p}/`),
      maxPosts: 3,
      postedLimit: "month",
      includeReposts: false,
      includeQuotePosts: false,
      scrapeReactions: false,
      scrapeComments: false,
    }),
    collect(items, targets) {
      const byAuthor = new Map<string, { text: string | undefined; date: string | undefined }[]>();
      for (const item of items.map(obj)) {
        const author = obj(item.author);
        const key = author.publicIdentifier ? `in/${String(author.publicIdentifier).toLowerCase()}` : author.universalName ? `company/${String(author.universalName).toLowerCase()}` : "";
        const text = str(item.content, 600);
        if (!key || !text) continue;
        byAuthor.set(key, [...(byAuthor.get(key) ?? []), { text, date: str(obj(item.postedAt).date, 40) }].slice(0, 3));
      }
      const out = new Map<string, Record<string, unknown>>();
      for (const target of targets) {
        const [person, company] = ["in/", "company/"].map((prefix) => target.split(" ").find((p) => p.startsWith(prefix)));
        const posts = { person: person ? byAuthor.get(person) : undefined, company: company ? byAuthor.get(company) : undefined };
        if (posts.person?.length || posts.company?.length) out.set(target, posts);
      }
      return out;
    },
  },
  google_maps: {
    actor: "compass/crawler-google-places",
    price: 0.0075,
    // The actor refuses lower caps.
    minCap: 0.5,
    memoryMb: 4096,
    timeoutSecs: 600,
    batch: 25,
    input: (targets) => ({
      searchStringsArray: targets,
      maxCrawledPlacesPerSearch: 1,
      language: "pl",
      // Review text is written by strangers and would reach the AI line: rating and count are enough.
      maxReviews: 0,
      scrapeReviewsPersonalData: false,
    }),
    collect(items, targets) {
      const out = new Map<string, Record<string, unknown>>();
      for (const item of items.map(obj)) {
        const search = String(item.searchString ?? "").trim().toLowerCase();
        const target = targets.find((t) => t.toLowerCase() === search);
        if (!target || out.has(target)) continue;
        out.set(target, {
          name: str(item.title, 200),
          category: str(item.categoryName, 100),
          rating: num(item.totalScore),
          reviews: num(item.reviewsCount),
          address: str(item.address, 200),
        });
      }
      return out;
    },
  },
};

// ---- Rows

const stale = sql`(${enrichment.status} in ('ok', 'empty') and ${enrichment.fetchedAt} < now() - make_interval(days => ${FRESH_DAYS})) or (${enrichment.status} = 'failed' and ${enrichment.fetchedAt} < now() - make_interval(hours => ${RETRY_FAILED_HOURS}))`;

const TERMINAL = ["ok", "empty", "failed"] as const;

/** Creates rows, or restarts stale ones; fresh data is kept. */
async function upsertRows(rows: { contactId: string; source: EnrichmentSource; target: string | null }[]) {
  if (rows.length === 0) return;
  await db
    .insert(enrichment)
    .values(rows.map((r) => ({ ...r, status: r.target ? ("queued" as const) : ("empty" as const) })))
    .onConflictDoUpdate({
      target: [enrichment.contactId, enrichment.source],
      set: { status: sql`excluded.status`, target: sql`excluded.target`, data: null, error: null, runId: null, fetchedAt: sql`now()` },
      setWhere: stale,
    });
}

/**
 * Makes sure every source has a row for these contacts (fresh data is reused). LinkedIn posts follow once the
 * profile or the company page is known: they are fetched for whatever was found.
 */
export async function ensureEnrichment(people: Pick<ContactRow, "id" | "website" | "email" | "company" | "customFields">[], sources: PersonalizationSource[]) {
  if (people.length === 0) return;
  await upsertRows(
    people.flatMap((person) => {
      const targets = targetsOf(person);
      return sources.map((source) => ({ contactId: person.id, source, target: targetFor(source, targets) }));
    }),
  );
  const linkedin = sources.filter((s) => s.startsWith("linkedin_"));
  if (linkedin.length === 0) return;
  const rows = await db
    .select({ contactId: enrichment.contactId, source: enrichment.source, status: enrichment.status, target: enrichment.target, data: enrichment.data })
    .from(enrichment)
    .where(and(inArray(enrichment.contactId, people.map((p) => p.id)), inArray(enrichment.source, ["linkedin_person", "linkedin_company", "linkedin_posts"])));
  const posts: { contactId: string; source: EnrichmentSource; target: string | null }[] = [];
  for (const person of people) {
    const mine = rows.filter((r) => r.contactId === person.id);
    // Also what another campaign asked for: the posts are one row of the contact, so every campaign must want the same.
    const linked = mine.filter((r) => r.source !== "linkedin_posts");
    if (linkedin.some((s) => !linked.some((r) => r.source === s)) || linked.some((r) => !(TERMINAL as readonly string[]).includes(r.status))) continue;
    const personRow = linked.find((r) => r.source === "linkedin_person" && r.status === "ok");
    const companySlug = String(linked.find((r) => r.source === "linkedin_company" && r.status === "ok")?.data?.universalName ?? "");
    const target = [personRow ? `in/${personRow.target}` : "", companySlug ? `company/${companySlug}` : ""].filter(Boolean).join(" ") || null;
    const existing = mine.find((r) => r.source === "linkedin_posts");
    // On its way, and paid for: what it brings is replaced only when it is here.
    if (existing && !(TERMINAL as readonly string[]).includes(existing.status)) continue;
    // Another profile or company was found since: the old posts belong to someone else.
    if (existing && existing.target !== target) await db.delete(enrichment).where(and(eq(enrichment.contactId, person.id), eq(enrichment.source, "linkedin_posts")));
    posts.push({ contactId: person.id, source: "linkedin_posts", target });
  }
  await upsertRows(posts);
}

// ---- The tick

export type EnrichmentDeps = { apify?: ApifyClient | null; fetch?: typeof fetchPage; signal?: AbortSignal };

/** Own website fetches, then Apify: finished runs are collected, idle sources start a new batch. */
export async function runEnrichment(deps: EnrichmentDeps = {}) {
  const apify = deps.apify === undefined ? ((await apifyConfigured()) ? apifyClient() : null) : deps.apify;
  const summary = { fetched: 0, started: 0, collected: 0 };
  summary.fetched = await fetchWebsites(deps.fetch ?? fetchPage, apify !== null, deps.signal);
  if (apify) {
    summary.collected = await collectRuns(apify);
    summary.started = await startRuns(apify);
  } else {
    // No Apify account: what only Apify can fetch stays empty.
    await db
      .update(enrichment)
      .set({ status: "empty", error: "apify_not_configured", fetchedAt: new Date() })
      .where(and(eq(enrichment.status, "queued"), or(sql`${enrichment.source} <> 'website'`, isNotNull(enrichment.error))));
  }
  return summary;
}

async function fetchWebsites(fetcher: typeof fetchPage, browserFallback: boolean, signal?: AbortSignal) {
  const rows = await db
    .select({ contactId: enrichment.contactId, target: enrichment.target })
    .from(enrichment)
    .where(and(eq(enrichment.source, "website"), eq(enrichment.status, "queued"), isNull(enrichment.error)))
    .limit(WEBSITE_FETCHES_PER_TICK);
  let done = 0;
  for (let i = 0; i < rows.length && !signal?.aborted; i += 5) {
    await Promise.all(
      rows.slice(i, i + 5).map(async (row) => {
        const where = and(eq(enrichment.contactId, row.contactId), eq(enrichment.source, "website"), eq(enrichment.status, "queued"));
        try {
          await settleWebsite(await fetcher(row.target ?? ""), where, browserFallback);
        } catch (error) {
          // One bad page fails its own row, never the whole tick.
          console.error(`enrichment: website of contact ${row.contactId} could not be stored (${error instanceof Error ? error.name : "unknown"})`);
          await db.update(enrichment).set({ status: "failed", error: "store_failed", fetchedAt: new Date() }).where(where);
        }
        done++;
      }),
    );
  }
  return done;
}

async function settleWebsite(result: Awaited<ReturnType<typeof fetchPage>>, where: ReturnType<typeof and>, browserFallback: boolean) {
  if (result.ok && result.page.text.length >= MIN_TEXT) {
    const { title, description, text } = result.page;
    await db
      .update(enrichment)
      .set({ status: "ok", data: { title: str(title, 200), description: str(description, 500), text: str(text, 4000) }, fetchedAt: new Date() })
      .where(where);
  } else if (browserFallback && (result.ok || ["http_error", "timeout", "network", "not_html"].includes(result.error))) {
    // Too little text or a refusal a real browser may get past; an address we refuse stays refused.
    await db.update(enrichment).set({ error: "needs_browser" }).where(where);
  } else {
    await db.update(enrichment).set({ status: result.ok ? "empty" : "failed", error: result.ok ? null : result.error, fetchedAt: new Date() }).where(where);
  }
}

/** Ends a run and fails the rows it still holds. */
async function failRun(runId: string, error: string) {
  await db.update(enrichment).set({ status: "failed", error, fetchedAt: new Date() }).where(and(eq(enrichment.runId, runId), eq(enrichment.status, "running")));
  await db.update(enrichmentRun).set({ status: "failed", finishedAt: new Date() }).where(eq(enrichmentRun.id, runId));
}

async function collectRuns(apify: ApifyClient) {
  const running = await db.select().from(enrichmentRun).where(eq(enrichmentRun.status, "running"));
  let collected = 0;
  for (const run of running) {
    const expired = Date.now() - run.startedAt.getTime() > RUN_STALE_MS;
    // A reservation whose start never finished (crash between the call and the update).
    if (!run.apifyRunId) {
      if (expired) await failRun(run.id, "apify_start_lost");
      continue;
    }
    try {
      const state = await apify.getRun(run.apifyRunId);
      if (!TERMINAL_STATUSES.has(state.status) && !expired) continue;
      const rows = await db.select({ contactId: enrichment.contactId, target: enrichment.target }).from(enrichment).where(and(eq(enrichment.runId, run.id), eq(enrichment.status, "running")));
      const targets = [...new Set(rows.map((r) => r.target ?? ""))];
      const found = TERMINAL_STATUSES.has(state.status) ? APIFY_SOURCES[run.source].collect(await apify.datasetItems(run.datasetId), targets) : new Map();
      const succeeded = state.status === "SUCCEEDED";
      for (const row of rows) {
        const data = found.get(row.target ?? "");
        await db
          .update(enrichment)
          .set(data ? { status: "ok", data, error: null, fetchedAt: new Date() } : { status: succeeded ? "empty" : "failed", error: succeeded ? null : "apify_run_failed", fetchedAt: new Date() })
          .where(and(eq(enrichment.contactId, row.contactId), eq(enrichment.source, run.source), eq(enrichment.runId, run.id)));
      }
      await db.update(enrichmentRun).set({ status: succeeded ? "done" : "failed", costUsd: state.costUsd, finishedAt: new Date() }).where(eq(enrichmentRun.id, run.id));
      collected++;
    } catch (error) {
      console.error(`enrichment: run ${run.id} (${run.source}) could not be read (${error instanceof ApifyError ? error.message : error instanceof Error ? error.name : "unknown"})`);
      // A run that cannot be read for half an hour would hold its source and rows forever.
      if (expired) await failRun(run.id, "apify_run_lost");
    }
  }
  return collected;
}

async function startRuns(apify: ApifyClient) {
  let started = 0;
  for (const source of ENRICHMENT_SOURCES) {
    const spec = APIFY_SOURCES[source];
    const queued = and(eq(enrichment.source, source), eq(enrichment.status, "queued"), source === "website" ? eq(enrichment.error, "needs_browser") : undefined);
    const rows = await db.select({ contactId: enrichment.contactId, target: enrichment.target }).from(enrichment).where(queued).orderBy(enrichment.fetchedAt).limit(spec.batch * 4);
    const targets = [...new Set(rows.map((r) => r.target ?? ""))].filter(Boolean).slice(0, spec.batch);
    if (targets.length === 0) continue;
    // Reserve the source first (unique while running): a second tick finds it taken and never pays twice.
    const [reserved] = await db.insert(enrichmentRun).values({ source, apifyRunId: "", datasetId: "" }).onConflictDoNothing().returning({ id: enrichmentRun.id });
    if (!reserved) continue;
    const contactIds = rows.filter((r) => targets.includes(r.target ?? "")).map((r) => r.contactId);
    const mine = and(queued, inArray(enrichment.contactId, contactIds), inArray(enrichment.target, targets));
    await db.update(enrichment).set({ status: "running", runId: reserved.id }).where(mine);
    try {
      const run = await apify.startRun(spec.actor, spec.input(targets), {
        maxUsd: Math.max(spec.minCap, spec.price * targets.length * 1.5),
        memoryMb: spec.memoryMb,
        timeoutSecs: spec.timeoutSecs,
      });
      await db.update(enrichmentRun).set({ apifyRunId: run.id, datasetId: run.datasetId }).where(eq(enrichmentRun.id, reserved.id));
      started++;
    } catch (error) {
      const code = error instanceof ApifyError ? error.message : "apify_failed";
      console.error(`enrichment: ${source} run could not start (${code})`);
      // Out of credit or a refused input: these targets fail now and are retried after a day.
      await failRun(reserved.id, code);
    }
  }
  return started;
}

/** Data minimisation: what the sources said about a contact is kept 30 days. */
export async function purgeEnrichment() {
  const deleted = await db
    .delete(enrichment)
    .where(and(inArray(enrichment.status, [...TERMINAL]), lt(enrichment.fetchedAt, sql`now() - make_interval(days => ${FRESH_DAYS})`)))
    .returning({ id: enrichment.contactId });
  await db.delete(enrichmentRun).where(and(eq(enrichmentRun.status, "done"), lt(enrichmentRun.startedAt, sql`now() - interval '90 days'`)));
  return deleted.length;
}
