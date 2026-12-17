import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { secret } from "@/lib/app-secrets";
import { readJson } from "@/lib/read-capped";

// HubSpot CRM API with fetch and a Service Key (or a legacy private app token). The token goes only in the
// Authorization header to the fixed host; errors are reported as codes with the HTTP status.
const BASE = "https://api.hubapi.com";
const TIMEOUT_MS = 30_000;
// Pages hold at most 100 records with the few properties asked for.
const MAX_BYTES = 5_000_000;
const RETRIES = 3;
const RETRYABLE = new Set([423, 429, 500, 502, 503, 504]);
// Creating calls are not idempotent: after a server error the record may exist, so only throttling is retried.
const THROTTLED = new Set([423, 429]);
// Search allows 5 requests per second per account.
const SEARCH_GAP_MS = 250;

export const DEAL_TO_CONTACT = 3;
export const NOTE_TO_CONTACT = 202;

export class HubspotError extends Error {
  constructor(readonly status: number) {
    super(`hubspot_${status}`);
  }
}

export const hubspotConfigured = async () => Boolean(await secret("hubspot"));

export type HubspotRecord = { id: string; properties: Record<string, string | null>; updatedAt?: string };
export type Pipeline = { id: string; label: string; stages: { id: string; label: string; displayOrder: number; closed: boolean; probability: number | null }[] };
export type Owner = { id: string; email: string };

export type HubSpot = {
  pipelines(): Promise<Pipeline[]>;
  owners(): Promise<Owner[]>;
  upsertContacts(inputs: { email: string; properties: Record<string, string> }[]): Promise<HubspotRecord[]>;
  updateContacts(inputs: { id: string; properties: Record<string, string> }[]): Promise<HubspotRecord[]>;
  readContacts(ids: string[], properties: string[]): Promise<HubspotRecord[]>;
  createDeal(properties: Record<string, string>, contactId: string): Promise<string>;
  updateDeal(id: string, properties: Record<string, string>): Promise<void>;
  dealContacts(dealId: string): Promise<string[]>;
  searchDeals(input: { since: number; pipelineId: string; properties: string[]; after?: string }): Promise<{ results: HubspotRecord[]; after?: string }>;
  createNote(body: string, timestamp: Date, contactId: string): Promise<string>;
};

const record = z.object({ id: z.string(), properties: z.record(z.string(), z.string().nullable()).default({}), updatedAt: z.string().optional() });
const results = z.object({ results: z.array(record) });
const searchPage = z.object({ results: z.array(record), paging: z.object({ next: z.object({ after: z.string() }).optional() }).optional() });
const pipelines = z.object({
  results: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      archived: z.boolean().optional(),
      stages: z.array(
        z.object({
          id: z.string(),
          label: z.string(),
          displayOrder: z.number(),
          archived: z.boolean().optional(),
          metadata: z.object({ isClosed: z.string().optional(), probability: z.string().optional() }).partial().default({}),
        }),
      ),
    }),
  ),
});
const owners = z.object({ results: z.array(z.object({ id: z.string(), email: z.string().nullish(), archived: z.boolean().optional() })), paging: z.object({ next: z.object({ after: z.string() }).optional() }).optional() });
const created = z.object({ id: z.string() });
const associations = z.object({ associations: z.object({ contacts: z.object({ results: z.array(z.object({ id: z.string() })) }).optional() }).optional() });

/** `token` defaults to the key saved in the panel or HUBSPOT_TOKEN, read at each call. */
export function hubspotClient(token?: string, f: typeof fetch = fetch, wait: (ms: number) => Promise<unknown> = sleep): HubSpot {
  async function call<T>(schema: z.ZodType<T>, path: string, init: RequestInit = {}, creates = false): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const response = await f(`${BASE}${path}`, {
        ...init,
        headers: { Authorization: `Bearer ${token ?? (await secret("hubspot")) ?? ""}`, "Content-Type": "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (response.ok) {
        const body = response.status === 204 ? {} : await readJson(response, MAX_BYTES).catch(() => null);
        const parsed = schema.safeParse(body);
        if (!parsed.success) throw new HubspotError(502);
        return parsed.data;
      }
      if (!(creates ? THROTTLED : RETRYABLE).has(response.status) || attempt >= RETRIES) throw new HubspotError(response.status);
      const retryAfter = Number(response.headers.get("Retry-After"));
      await wait(Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter, 60) * 1000 : 2000 * 2 ** attempt);
    }
  }
  const post = <T>(schema: z.ZodType<T>, path: string, body: unknown, creates = false) => call(schema, path, { method: "POST", body: JSON.stringify(body) }, creates);

  return {
    async pipelines() {
      const data = await call(pipelines, "/crm/v3/pipelines/deals");
      return data.results
        .filter((p) => !p.archived)
        .map((p) => ({
          id: p.id,
          label: p.label,
          stages: p.stages
            .filter((s) => !s.archived)
            .sort((a, b) => a.displayOrder - b.displayOrder)
            .map((s) => ({
              id: s.id,
              label: s.label,
              displayOrder: s.displayOrder,
              closed: s.metadata.isClosed === "true",
              probability: s.metadata.probability === undefined ? null : Number(s.metadata.probability),
            })),
        }));
    },
    async owners() {
      const all: Owner[] = [];
      let after: string | undefined;
      for (let page = 0; page < 20; page++) {
        const data = await call(owners, `/crm/v3/owners?limit=500${after ? `&after=${encodeURIComponent(after)}` : ""}`);
        for (const o of data.results) if (o.email && !o.archived) all.push({ id: o.id, email: o.email.toLowerCase() });
        after = data.paging?.next?.after;
        if (!after) break;
      }
      return all;
    },
    async upsertContacts(inputs) {
      if (inputs.length === 0) return [];
      const data = await post(results, "/crm/v3/objects/contacts/batch/upsert", { inputs: inputs.map((i) => ({ id: i.email, idProperty: "email", properties: i.properties })) });
      return data.results;
    },
    async updateContacts(inputs) {
      if (inputs.length === 0) return [];
      return (await post(results, "/crm/v3/objects/contacts/batch/update", { inputs })).results;
    },
    async readContacts(ids, properties) {
      if (ids.length === 0) return [];
      return (await post(results, "/crm/v3/objects/contacts/batch/read", { properties, inputs: ids.map((id) => ({ id })) })).results;
    },
    async createDeal(properties, contactId) {
      const data = await post(created, "/crm/v3/objects/deals", {
        properties,
        associations: [{ to: { id: contactId }, types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: DEAL_TO_CONTACT }] }],
      }, true);
      return data.id;
    },
    async updateDeal(id, properties) {
      await call(z.unknown(), `/crm/v3/objects/deals/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ properties }) });
    },
    async dealContacts(dealId) {
      const data = await call(associations, `/crm/v3/objects/deals/${encodeURIComponent(dealId)}?associations=contacts`);
      return data.associations?.contacts?.results.map((r) => r.id) ?? [];
    },
    async searchDeals({ since, pipelineId, properties, after }) {
      await wait(SEARCH_GAP_MS);
      const data = await post(searchPage, "/crm/v3/objects/deals/search", {
        filterGroups: [
          {
            filters: [
              { propertyName: "hs_lastmodifieddate", operator: "GTE", value: String(since) },
              { propertyName: "pipeline", operator: "EQ", value: pipelineId },
            ],
          },
        ],
        sorts: [{ propertyName: "hs_lastmodifieddate", direction: "ASCENDING" }],
        properties,
        limit: 200,
        ...(after && { after }),
      });
      return { results: data.results, after: data.paging?.next?.after };
    },
    async createNote(body, timestamp, contactId) {
      const data = await post(created, "/crm/v3/objects/notes", {
        properties: { hs_note_body: body.slice(0, 65_000), hs_timestamp: timestamp.toISOString() },
        associations: [{ to: { id: contactId }, types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: NOTE_TO_CONTACT }] }],
      }, true);
      return data.id;
    },
  };
}
