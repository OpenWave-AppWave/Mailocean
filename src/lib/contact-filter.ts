import { LEAD_STATUSES } from "@/db/schema";
import { toStorable } from "@/lib/contact-import";

// The contact list's filters and sort, kept in the URL so a view can be bookmarked, shared and exported.
export const CONTACT_STATUSES = ["valid", "invalid", "blocked"] as const;
export const ADDED = ["today", "7d", "30d"] as const;
export const SOURCES = ["apollo", "maps", "import", "manual"] as const;
export const ENGAGEMENTS = ["new", "contacted", "replied", "bounced"] as const;
export const HAS = ["website", "phone", "linkedin"] as const;
export const STAGE_FILTERS = ["none", "any", ...LEAD_STATUSES] as const;
export const TEXT_FIELDS = ["title", "city", "country", "industry"] as const;
export const SORTS = ["added", "email", "name", "company", "city"] as const;

export type ContactFilter = {
  q?: string;
  listId?: string;
  status?: (typeof CONTACT_STATUSES)[number];
  added?: (typeof ADDED)[number];
  source?: (typeof SOURCES)[number];
  engagement?: (typeof ENGAGEMENTS)[number];
  stage?: (typeof STAGE_FILTERS)[number];
  owner?: string;
  has?: (typeof HAS)[number][];
  title?: string;
  city?: string;
  country?: string;
  industry?: string;
  sort?: (typeof SORTS)[number];
  dir?: "asc" | "desc";
  page?: number;
};

/** Query keys that narrow the list (sort and page only reorder it). */
export const FILTER_KEYS = ["q", "list", "status", "added", "source", "engagement", "stage", "owner", "has", ...TEXT_FIELDS] as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// better-auth ids: 32 url-safe characters.
const MEMBER_ID = /^[A-Za-z0-9_-]{8,64}$/;

function pick<T extends string>(options: readonly T[], value: string | null | undefined): T | undefined {
  return options.find((o) => o === value);
}

function text(value: string | null | undefined) {
  // toStorable: a NUL or broken surrogate in a link would otherwise make Postgres refuse the query.
  return toStorable(value ?? "").trim().slice(0, 100) || undefined;
}

/** Reads a filter from URL parameters; anything unknown or malformed is dropped, never rejected. */
export function parseContactFilter(params: URLSearchParams): ContactFilter {
  const get = (key: string) => params.get(key);
  const list = get("list");
  const owner = get("owner");
  const has = [...new Set((get("has") ?? "").split(",").map((h) => pick(HAS, h)).filter((h) => h !== undefined))];
  return {
    q: text(get("q")),
    listId: list && UUID.test(list) ? list : undefined,
    status: pick(CONTACT_STATUSES, get("status")),
    added: pick(ADDED, get("added")),
    source: pick(SOURCES, get("source")),
    engagement: pick(ENGAGEMENTS, get("engagement")),
    stage: pick(STAGE_FILTERS, get("stage")),
    owner: owner === "me" || (owner && MEMBER_ID.test(owner)) ? owner : undefined,
    has: has.length ? has : undefined,
    title: text(get("title")),
    city: text(get("city")),
    country: text(get("country")),
    industry: text(get("industry")),
    sort: pick(SORTS, get("sort")),
    dir: pick(["asc", "desc"] as const, get("dir")),
    page: Math.min(Math.max(1, Number.parseInt(get("page") ?? "", 10) || 1), 10_000),
  };
}

/** The URL query for a filter, without defaults, so links stay short. */
export function contactFilterQuery(filter: ContactFilter) {
  const query = new URLSearchParams();
  const set = (key: string, value: string | undefined) => {
    if (value) query.set(key, value);
  };
  set("q", filter.q);
  set("list", filter.listId);
  set("status", filter.status);
  set("added", filter.added);
  set("source", filter.source);
  set("engagement", filter.engagement);
  set("stage", filter.stage);
  set("owner", filter.owner);
  set("has", filter.has?.join(","));
  for (const key of TEXT_FIELDS) set(key, filter[key]);
  if (filter.sort && filter.sort !== "added") set("sort", filter.sort);
  if (filter.dir && filter.dir !== defaultDir(filter.sort)) set("dir", filter.dir);
  if (filter.page && filter.page > 1) set("page", String(filter.page));
  return query;
}

/** Newest first for the date, A to Z for text. */
export function defaultDir(sort: ContactFilter["sort"]) {
  return !sort || sort === "added" ? "desc" : "asc";
}

export function isFiltered(filter: ContactFilter) {
  return Boolean(
    filter.q ||
      filter.listId ||
      filter.status ||
      filter.added ||
      filter.source ||
      filter.engagement ||
      filter.stage ||
      filter.owner ||
      filter.has ||
      TEXT_FIELDS.some((key) => filter[key]),
  );
}
