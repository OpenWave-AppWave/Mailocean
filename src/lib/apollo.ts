import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { secret } from "@/lib/app-secrets";
import type { PeopleFilters } from "@/lib/apollo-filters";
import { readJson } from "@/lib/read-capped";

export { EMAIL_STATUSES, EMPLOYEE_RANGES, type PeopleFilters, SENIORITIES } from "@/lib/apollo-filters";

// Apollo.io API with fetch. The key goes only in the x-api-key header to the fixed host; errors are codes.
const BASE = "https://api.apollo.io/api/v1";
const TIMEOUT_MS = 30_000;
// A search page holds at most 100 people, a reveal 10.
const MAX_BYTES = 5_000_000;

export class ApolloError extends Error {
  constructor(readonly status: number) {
    super(`apollo_${status}`);
  }
}

export const apolloConfigured = async () => Boolean(await secret("apollo"));

export type ApolloPerson = { id: string; firstName: string; lastName: string; title: string | null; company: string | null; hasEmail: boolean };
export type ApolloMatch = {
  id: string;
  firstName: string | null;
  lastName: string | null;
  title: string | null;
  email: string | null;
  emailStatus: string | null;
  linkedinUrl: string | null;
  city: string | null;
  state: string | null;
  country: string | null;
  company: string | null;
  website: string | null;
  industry: string | null;
  employees: number | null;
};

export type Apollo = {
  searchPeople(filters: PeopleFilters, page: number): Promise<{ people: ApolloPerson[]; total: number }>;
  revealPeople(ids: string[]): Promise<{ matches: ApolloMatch[]; credits: number }>;
};

const s = z.string().nullish();
const searchResponse = z.object({
  total_entries: z.number().default(0),
  people: z
    .array(
      z.object({
        id: z.string(),
        first_name: s,
        last_name_obfuscated: s,
        last_name: s,
        title: s,
        has_email: z.boolean().nullish(),
        organization: z.object({ name: s }).nullish(),
      }),
    )
    .default([]),
});
const match = z.object({
  id: z.string(),
  first_name: s,
  last_name: s,
  title: s,
  email: s,
  email_status: s,
  linkedin_url: s,
  city: s,
  state: s,
  country: s,
  organization: z.object({ name: s, website_url: s, industry: s, estimated_num_employees: z.number().nullish() }).nullish(),
});
const revealResponse = z.object({ matches: z.array(match.nullable()).default([]), credits_consumed: z.coerce.number().nullish() });

/** Apollo takes search filters as query parameters, arrays as `name[]=value`. */
export function searchQuery(f: PeopleFilters, page: number) {
  const q = new URLSearchParams({ page: String(page), per_page: "100" });
  const many = (name: string, values: readonly string[]) => {
    for (const v of values) q.append(`${name}[]`, v);
  };
  many("person_titles", f.titles);
  if (f.titles.length) q.set("include_similar_titles", String(f.similarTitles));
  many("person_seniorities", f.seniorities);
  many("person_locations", f.personLocations);
  many("organization_locations", f.companyLocations);
  many("organization_num_employees_ranges", f.employeeRanges);
  if (f.revenueMin !== null) q.set("revenue_range[min]", String(f.revenueMin));
  if (f.revenueMax !== null) q.set("revenue_range[max]", String(f.revenueMax));
  many("organization_industries", f.industries.map((i) => i.toLowerCase()));
  if (f.keywords) q.set("q_keywords", f.keywords);
  many("currently_using_any_of_technology_uids", f.technologies);
  many("q_organization_domains_list", f.domains);
  many("not_organization_websites_list", f.excludeDomains);
  many("contact_email_status", f.emailStatuses);
  return q;
}

/** `key` defaults to the key saved in the panel or APOLLO_API_KEY, read at each call. */
export function apolloClient(key?: string, f: typeof fetch = fetch, wait: (ms: number) => Promise<unknown> = sleep): Apollo {
  async function call<T>(schema: z.ZodType<T>, path: string, body?: unknown): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const response = await f(`${BASE}${path}`, {
        method: "POST",
        headers: { "x-api-key": key ?? (await secret("apollo")) ?? "", "Content-Type": "application/json", "Cache-Control": "no-cache" },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (response.ok) {
        const parsed = schema.safeParse(await readJson(response, MAX_BYTES).catch(() => null));
        if (!parsed.success) throw new ApolloError(502);
        return parsed.data;
      }
      // Only throttling is retried: a reveal that failed with a server error may already have spent credits.
      const retryAfter = Number(response.headers.get("retry-after"));
      if (response.status !== 429 || attempt >= 2 || !(retryAfter > 0 && retryAfter <= 60)) throw new ApolloError(response.status);
      await wait(retryAfter * 1000);
    }
  }
  return {
    async searchPeople(filters, page) {
      const data = await call(searchResponse, `/mixed_people/api_search?${searchQuery(filters, page)}`);
      return {
        total: data.total_entries,
        people: data.people.map((p) => ({
          id: p.id,
          firstName: p.first_name ?? "",
          lastName: p.last_name ?? p.last_name_obfuscated ?? "",
          title: p.title ?? null,
          company: p.organization?.name ?? null,
          hasEmail: p.has_email === true,
        })),
      };
    },
    async revealPeople(ids) {
      if (ids.length === 0) return { matches: [], credits: 0 };
      const data = await call(revealResponse, "/people/bulk_match", { details: ids.map((id) => ({ id })) });
      return {
        credits: data.credits_consumed ?? 0,
        matches: data.matches.flatMap((m) =>
          m
            ? [
                {
                  id: m.id,
                  firstName: m.first_name ?? null,
                  lastName: m.last_name ?? null,
                  title: m.title ?? null,
                  email: m.email ?? null,
                  emailStatus: m.email_status ?? null,
                  linkedinUrl: m.linkedin_url ?? null,
                  city: m.city ?? null,
                  state: m.state ?? null,
                  country: m.country ?? null,
                  company: m.organization?.name ?? null,
                  website: m.organization?.website_url ?? null,
                  industry: m.organization?.industry ?? null,
                  employees: m.organization?.estimated_num_employees ?? null,
                },
              ]
            : [],
        ),
      };
    },
  };
}
