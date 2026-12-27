import { and, count, desc, eq, gt, inArray, isNotNull, lt, or, sql, type SQL } from "drizzle-orm";
import { contact, type MapsPlace, mapsSearch, paidOrder } from "@/db/schema";
import { type Apollo, apolloClient, ApolloError, type ApolloMatch, type PeopleFilters } from "@/lib/apollo";
import { type ApifyClient, apifyClient, apifyConfigured, ApifyError, TERMINAL_STATUSES } from "@/lib/apify";
import { isValidEmail, MAX_VALUE_LENGTH, normaliseEmail, toStorable } from "@/lib/contact-import";
import { addToList, allowColdMail, blockedAddresses, createContact } from "@/lib/contacts";
import { checkDomains } from "@/lib/email-check";
import { db } from "@/lib/db";
import { eachAlone } from "@/lib/each-alone";
import { areasGeolocation } from "@/lib/maps-areas";
import { MAX_MAPS_PLACES, mapsMaxUsd, mapsPerSearch } from "@/lib/maps-cost";

const REVEAL_BATCH = 10;
export const MAX_SELECTION = 100;
const MAPS_ACTOR = "compass/crawler-google-places";

const text = (value: string | null | undefined, max = 200) => {
  const cut = toStorable((value ?? "").trim().slice(0, Math.min(max, MAX_VALUE_LENGTH)));
  return cut || undefined;
};
const webUrl = (value: string | null | undefined) => {
  try {
    const url = new URL(value ?? "");
    // Too long is dropped, not cut: a cut URL may point elsewhere or no longer parse.
    return (url.protocol === "https:" || url.protocol === "http:") && url.href.length <= 500 ? toStorable(url.href) : undefined;
  } catch {
    return undefined;
  }
};
const today = () => new Date().toISOString().slice(0, 10);

export type AddSummary = { added: number; existing: number; noEmail: number; blocked: number; failed: number; credits?: number };

/** Saves one found person or business as a contact on the list (or adds the existing contact to it). */
async function save(actorId: string, listId: string, email: string, fields: Omit<Parameters<typeof createContact>[1], "email">, summary: AddSummary) {
  const address = normaliseEmail(email);
  // Apollo's stand-in for a locked address is well-formed but belongs to nobody.
  if (!isValidEmail(address) || address.startsWith("email_not_unlocked")) return void summary.noEmail++;
  if ((await blockedAddresses([address])).size > 0) return void summary.blocked++;
  // A domain that takes no mail would only be stored as invalid: skipped like a blocked address.
  if ((await checkDomains([address.split("@")[1]])).get(address.split("@")[1]) === false) return void summary.blocked++;
  const created = await createContact(actorId, { ...fields, email: address, listIds: [listId] });
  if (created.ok) return void summary.added++;
  if (created.error === "already_exists" && "existingId" in created) {
    await addToList(listId, [created.existingId]);
    await allowColdMail(created.existingId, actorId);
    // The existing contact learns its Apollo id (if it had none), so searches mark the person as saved.
    const apolloId = fields.custom?.apollo_id;
    if (apolloId) {
      await db
        .update(contact)
        .set({ customFields: sql`jsonb_build_object('apollo_id', ${apolloId}::text) || ${contact.customFields}` })
        .where(and(eq(contact.id, created.existingId), sql`not (${contact.customFields} ? 'apollo_id')`));
    }
    return void summary.existing++;
  }
  if (created.error === "blocked") return void summary.blocked++;
  summary.failed++;
}

const custom = (values: Record<string, string | number | null | undefined>) =>
  Object.fromEntries(Object.entries(values).flatMap(([k, v]) => (v === null || v === undefined || v === "" ? [] : [[k, text(String(v), 500) ?? ""]])));

// ---- Apollo

/** One page of Apollo people (free), with the ones already in MailOcean marked. */
export async function searchApollo(filters: PeopleFilters, page: number, client: Apollo = apolloClient()) {
  const result = await client.searchPeople(filters, page);
  const ids = result.people.map((p) => p.id);
  const known = ids.length
    ? await db.select({ id: sql<string>`${contact.customFields} ->> 'apollo_id'` }).from(contact).where(inArray(sql`${contact.customFields} ->> 'apollo_id'`, ids))
    : [];
  const saved = new Set(known.map((k) => k.id));
  return { total: result.total, people: result.people.map((p) => ({ ...p, saved: saved.has(p.id) })) };
}

function apolloFields(m: ApolloMatch) {
  return {
    firstName: text(m.firstName),
    lastName: text(m.lastName),
    title: text(m.title),
    company: text(m.company),
    website: webUrl(m.website),
    custom: custom({
      linkedin: webUrl(m.linkedinUrl),
      city: m.city,
      // The state picks the time zone in countries that span several (feature 025).
      state: m.state,
      country: m.country,
      industry: m.industry,
      employees: m.employees,
      apollo_id: m.id,
      email_status: m.emailStatus,
      source: "Apollo",
      source_date: today(),
    }),
  };
}

const savedPeople = (ids: string[]) =>
  db
    .select({ contactId: contact.id, id: sql<string>`${contact.customFields} ->> 'apollo_id'` })
    .from(contact)
    .where(inArray(sql`${contact.customFields} ->> 'apollo_id'`, ids));

/** False when this order was taken already: its first request is at work, or done. */
export async function takeOrder(id: string) {
  await db.delete(paidOrder).where(lt(paidOrder.createdAt, sql`now() - interval '1 day'`));
  return (await db.insert(paidOrder).values({ id }).onConflictDoNothing().returning({ id: paidOrder.id })).length > 0;
}

/** Reveals emails (credits) for the chosen people, 10 per request, and saves those with a work email. */
export async function addApolloPeople(actorId: string, ids: string[], listId: string, client: Apollo = apolloClient()): Promise<AddSummary & { error?: string }> {
  const summary: AddSummary & { error?: string } = { added: 0, existing: 0, noEmail: 0, blocked: 0, failed: 0, credits: 0 };
  const requested = [...new Set(ids)].slice(0, MAX_SELECTION);
  // People already saved are never revealed (and paid for) again.
  const known = await savedPeople(requested);
  const saved = new Set(known.map((r) => r.id));
  // Already saved people still join the chosen list.
  await addToList(listId, known.map((r) => r.contactId));
  summary.existing = saved.size;
  const unique = requested.filter((id) => !saved.has(id));
  for (let i = 0; i < unique.length; i += REVEAL_BATCH) {
    // Asked again for each part: another order, from another tab, may have bought them meanwhile.
    const now = await savedPeople(unique.slice(i, i + REVEAL_BATCH));
    await addToList(listId, now.map((r) => r.contactId));
    summary.existing += now.length;
    const chunk = unique.slice(i, i + REVEAL_BATCH).filter((id) => !now.some((r) => r.id === id));
    if (!chunk.length) continue;
    let revealed: Awaited<ReturnType<Apollo["revealPeople"]>>;
    try {
      revealed = await client.revealPeople(chunk);
    } catch (error) {
      // What was already revealed and saved stays; the member sees it with the error.
      summary.error = apolloErrorCode(error);
      break;
    }
    const { matches, credits } = revealed;
    summary.credits = (summary.credits ?? 0) + credits;
    summary.noEmail += chunk.length - matches.length;
    for (const m of matches) {
      if (!m.email || m.emailStatus === "unavailable") {
        summary.noEmail++;
        continue;
      }
      await save(actorId, listId, m.email, apolloFields(m), summary);
    }
  }
  return summary;
}

// ---- Google Maps (Apify)

export type MapsInput = (typeof mapsSearch.$inferInsert)["input"];

const MAPS_TIMEOUT_SECS = 1800;
/** Searches one member may have running at once; each is capped by its own price limit at Apify. */
export const MAX_RUNNING_MAPS = 5;

/** A run past its timeout (plus a margin) is over even if nobody collected it: it no longer blocks the member. */
async function endOverdue(apify: ApifyClient, whose?: SQL) {
  const over = await db
    .update(mapsSearch)
    .set({ status: "failed", finishedAt: new Date() })
    .where(and(whose, eq(mapsSearch.status, "running"), lt(mapsSearch.createdAt, sql`now() - make_interval(secs => ${MAPS_TIMEOUT_SECS + 900})`)))
    .returning({ datasetId: mapsSearch.datasetId });
  await deleteDatasets(apify, over.map((r) => r.datasetId));
}

export async function startMapsSearch(actorId: string, input: MapsInput, apify: ApifyClient = apifyClient()) {
  await endOverdue(apify, eq(mapsSearch.createdById, actorId));
  const maxUsd = mapsMaxUsd(input);
  // Reserved before Apify is paid: counted and inserted under a per-member lock, so parallel starts cannot pass the cap.
  const row = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`maps-search:${actorId}`}))`);
    const [{ running }] = await tx.select({ running: count() }).from(mapsSearch).where(and(eq(mapsSearch.createdById, actorId), eq(mapsSearch.status, "running")));
    // The same search again, after a second press or a lost answer, is the one that runs: it is not paid for twice. One
    // that never heard from Apify holds a repeat back for two minutes, long enough for its start to be over.
    const [same] = await tx
      .select({ id: mapsSearch.id, runId: mapsSearch.apifyRunId })
      .from(mapsSearch)
      .where(and(eq(mapsSearch.createdById, actorId), eq(mapsSearch.status, "running"), eq(mapsSearch.input, input), or(isNotNull(mapsSearch.apifyRunId), gt(mapsSearch.createdAt, sql`now() - interval '2 minutes'`))))
      .orderBy(sql`${mapsSearch.apifyRunId} is null`)
      .limit(1);
    if (same) return same.runId ? { id: same.id, runs: true } : "maps_unclear";
    if (running >= MAX_RUNNING_MAPS) return "maps_running";
    const [inserted] = await tx.insert(mapsSearch).values({ createdById: actorId, input, maxUsd }).returning({ id: mapsSearch.id });
    return { ...inserted, runs: false };
  });
  if (typeof row === "string") return { ok: false as const, error: row };
  if (row.runs) return { ok: true as const, id: row.id };
  try {
    const run = await apify.startRun(
      MAPS_ACTOR,
      {
        searchStringsArray: input.terms,
        // Map areas replace the location (the actor searches one area per run); the location then only names the search.
        ...(input.areas?.length ? { customGeolocation: areasGeolocation(input.areas) } : { locationQuery: input.location }),
        maxCrawledPlacesPerSearch: mapsPerSearch(input),
        language: "pl",
        ...(input.minStars && { placeMinimumStars: input.minStars }),
        website: input.withWebsite ? "withWebsite" : "allPlaces",
        skipClosedPlaces: input.skipClosed,
        scrapeContacts: input.emails,
        scrapeReviewsPersonalData: false,
        maxReviews: 0,
      },
      { maxUsd, memoryMb: 4096, timeoutSecs: MAPS_TIMEOUT_SECS },
    );
    await db.update(mapsSearch).set({ apifyRunId: run.id, datasetId: run.datasetId }).where(eq(mapsSearch.id, row.id));
    return { ok: true as const, id: row.id };
  } catch (error) {
    console.error(`maps-search: could not start (${error instanceof ApifyError ? error.message : error instanceof Error ? error.name : "unknown"})`);
    // Only a refusal says that nothing runs. Without one the search may be going and paid for: it keeps its place until its time is up.
    if (!(error instanceof ApifyError) || error.status >= 500) return { ok: false as const, error: "maps_unclear" };
    await db.update(mapsSearch).set({ status: "failed", finishedAt: new Date() }).where(eq(mapsSearch.id, row.id));
    // 402: the Apify plan has no memory left for one more run while others are going.
    return { ok: false as const, error: error instanceof ApifyError && error.status === 402 ? "maps_apify_busy" : "maps_failed" };
  }
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** Compact, sanitised places: only what the table shows and what a contact keeps. */
export function compactPlaces(items: unknown[]): MapsPlace[] {
  const seen = new Set<string>();
  const places: MapsPlace[] = [];
  for (const raw of items) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const placeId = text(String(item.placeId ?? ""), 200);
    const name = text(typeof item.title === "string" ? item.title : "");
    if (!placeId || !name || seen.has(placeId)) continue;
    seen.add(placeId);
    places.push({
      placeId,
      name,
      category: text(typeof item.categoryName === "string" ? item.categoryName : ""),
      rating: num(item.totalScore),
      reviews: num(item.reviewsCount),
      address: text(typeof item.address === "string" ? item.address : ""),
      city: text(typeof item.city === "string" ? item.city : ""),
      state: text(typeof item.state === "string" ? item.state : ""),
      country: text(typeof item.countryCode === "string" ? item.countryCode : "", 2),
      website: webUrl(typeof item.website === "string" ? item.website : ""),
      phone: text(typeof item.phone === "string" ? item.phone : "", 50),
      url: webUrl(typeof item.url === "string" ? item.url : ""),
      emails: [...new Set(strings(item.emails).map(normaliseEmail).filter(isValidEmail))].slice(0, 5),
      linkedin: webUrl(strings(item.linkedIns)[0]),
    });
    if (places.length >= MAX_MAPS_PLACES) break;
  }
  return places;
}

const MAPS_FIELDS = ["placeId", "title", "categoryName", "totalScore", "reviewsCount", "address", "city", "state", "countryCode", "website", "phone", "url", "emails", "linkedIns"];

/** Collects a finished run's places (a running one is only checked); the raw dataset is then deleted at Apify. */
export async function refreshMapsSearch(id: string, apify: ApifyClient = apifyClient()) {
  const [search] = await db.select().from(mapsSearch).where(eq(mapsSearch.id, id));
  if (!search) return null;
  const view = (row: typeof search) => ({ status: row.status, results: row.results });
  if (search.status !== "running" || !search.apifyRunId || !search.datasetId) return view(search);
  try {
    const run = await apify.getRun(search.apifyRunId);
    if (!TERMINAL_STATUSES.has(run.status)) return view(search);
    const places = compactPlaces(await apify.datasetItems(search.datasetId, MAPS_FIELDS));
    const [row] = await db
      .update(mapsSearch)
      .set({ status: run.status === "SUCCEEDED" || places.length > 0 ? "done" : "failed", results: places, costUsd: run.costUsd, finishedAt: new Date() })
      .where(and(eq(mapsSearch.id, id), eq(mapsSearch.status, "running")))
      .returning();
    await apify.deleteDataset(search.datasetId).catch(() => undefined);
    return view(row ?? search);
  } catch (error) {
    console.error(`maps-search: ${id} could not be read (${error instanceof ApifyError ? error.message : error instanceof Error ? error.name : "unknown"})`);
    return view(search);
  }
}

/** Runs nobody opened: collected in the background so results are kept and members are not blocked. */
export async function collectMapsSearches(apify: ApifyClient = apifyClient()) {
  const running = await db.select({ id: mapsSearch.id }).from(mapsSearch).where(eq(mapsSearch.status, "running"));
  await eachAlone("maps-collect", running, ({ id }) => refreshMapsSearch(id, apify));
  await endOverdue(apify);
  return running.length;
}

export function recentMapsSearches() {
  return db
    .select({ id: mapsSearch.id, input: mapsSearch.input, status: mapsSearch.status, createdAt: mapsSearch.createdAt, places: sql<number>`jsonb_array_length(${mapsSearch.results})::int` })
    .from(mapsSearch)
    .orderBy(desc(mapsSearch.createdAt))
    .limit(10);
}

/** The business's own address if it has one on its domain, otherwise the first one found. */
export function bestEmail(place: MapsPlace) {
  const host = place.website ? new URL(place.website).hostname.replace(/^www\./, "") : "";
  return place.emails.find((e) => host && e.endsWith(`@${host}`)) ?? place.emails[0] ?? null;
}

export async function addMapsPlaces(actorId: string, searchId: string, placeIds: string[], listId: string): Promise<AddSummary> {
  const summary: AddSummary = { added: 0, existing: 0, noEmail: 0, blocked: 0, failed: 0 };
  const [search] = await db.select({ results: mapsSearch.results }).from(mapsSearch).where(eq(mapsSearch.id, searchId));
  if (!search) return summary;
  const chosen = new Set(placeIds.slice(0, MAX_SELECTION));
  for (const place of search.results.filter((p) => chosen.has(p.placeId))) {
    const email = bestEmail(place);
    if (!email) {
      summary.noEmail++;
      continue;
    }
    await save(
      actorId,
      listId,
      email,
      {
        company: place.name,
        website: place.website,
        phone: place.phone,
        custom: custom({
          city: place.city,
          state: place.state,
          country: place.country,
          address: place.address,
          category: place.category,
          rating: place.rating,
          reviews: place.reviews,
          maps_url: place.url,
          linkedin: place.linkedin,
          source: "Google Maps",
          source_date: today(),
        }),
      },
      summary,
    );
  }
  return summary;
}

/** Raw results left at Apify (runs never collected) go too; best effort, Apify's own retention covers the rest. */
async function deleteDatasets(apify: ApifyClient | null, ids: (string | null)[]) {
  if (!apify) return;
  for (const id of ids) if (id) await apify.deleteDataset(id).catch(() => undefined);
}

/** Searches and their results are kept 30 days. */
export async function purgeMapsSearches(client?: ApifyClient | null) {
  const apify = client === undefined ? ((await apifyConfigured()) ? apifyClient() : null) : client;
  const deleted = await db.delete(mapsSearch).where(lt(mapsSearch.createdAt, sql`now() - interval '30 days'`)).returning({ datasetId: mapsSearch.datasetId, status: mapsSearch.status });
  await deleteDatasets(apify, deleted.filter((r) => r.status !== "done").map((r) => r.datasetId));
  return deleted.length;
}

export const apolloErrorCode = (error: unknown) =>
  error instanceof ApolloError ? (error.status === 401 || error.status === 403 ? "apollo_unauthorized" : error.status === 429 ? "apollo_rate_limited" : error.status === 422 ? "apollo_invalid" : "apollo_failed") : "apollo_failed";
