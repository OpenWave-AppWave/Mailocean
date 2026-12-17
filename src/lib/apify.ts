import { z } from "zod";
import { secret } from "@/lib/app-secrets";
import { readJson } from "@/lib/read-capped";

// Apify REST API (v2) with fetch: start a run, poll it, read its dataset. The token goes only in the
// Authorization header (URLs end up in logs); errors are reported as codes with the HTTP status.
const BASE = "https://api.apify.com/v2";
const TIMEOUT_MS = 30_000;
// Datasets come back whole (up to 1000 items with the kept fields); run objects are a few KB.
const MAX_BYTES = 20_000_000;

export const TERMINAL_STATUSES = new Set(["SUCCEEDED", "FAILED", "TIMED-OUT", "ABORTED"]);

export type ApifyRun = { id: string; status: string; datasetId: string; costUsd: number | null };
export type ApifyClient = {
  startRun(actor: string, input: object, caps: { maxUsd: number; memoryMb: number; timeoutSecs: number }): Promise<ApifyRun>;
  getRun(id: string): Promise<ApifyRun>;
  datasetItems(datasetId: string, fields?: string[]): Promise<unknown[]>;
  deleteDataset(datasetId: string): Promise<void>;
};

export class ApifyError extends Error {
  constructor(readonly status: number) {
    super(`apify_${status}`);
  }
}

export const apifyConfigured = async () => Boolean(await secret("apify"));

async function call(path: string, init: RequestInit, f: typeof fetch, token: string | undefined) {
  const response = await f(`${BASE}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token ?? (await secret("apify")) ?? ""}`, "Content-Type": "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new ApifyError(response.status);
  return response.status === 204
    ? null
    : readJson(response, MAX_BYTES).catch(() => {
        throw new ApifyError(502);
      });
}

const runPayload = z.object({
  data: z.object({ id: z.string(), status: z.string(), defaultDatasetId: z.string(), usageTotalUsd: z.number().nullish() }),
});

function toRun(payload: unknown): ApifyRun {
  const parsed = runPayload.safeParse(payload);
  if (!parsed.success) throw new ApifyError(502);
  const { id, status, defaultDatasetId, usageTotalUsd } = parsed.data.data;
  return { id, status, datasetId: defaultDatasetId, costUsd: usageTotalUsd ?? null };
}

/** `token` defaults to the key saved in the panel or APIFY_TOKEN, read at each call. */
export function apifyClient(f: typeof fetch = fetch, token?: string): ApifyClient {
  return {
    async startRun(actor, input, caps) {
      const query = new URLSearchParams({ maxTotalChargeUsd: caps.maxUsd.toFixed(2), memory: String(caps.memoryMb), timeout: String(caps.timeoutSecs) });
      return toRun(await call(`/actors/${actor.replace("/", "~")}/runs?${query}`, { method: "POST", body: JSON.stringify(input) }, f, token));
    },
    async getRun(id) {
      return toRun(await call(`/actor-runs/${encodeURIComponent(id)}`, {}, f, token));
    },
    async datasetItems(datasetId, fields) {
      // Only the fields we keep are downloaded (data minimisation, bounded size).
      const only = fields?.length ? `&fields=${encodeURIComponent(fields.join(","))}` : "";
      const items = await call(`/datasets/${encodeURIComponent(datasetId)}/items?clean=true&format=json&limit=1000${only}`, {}, f, token);
      return Array.isArray(items) ? items : [];
    },
    async deleteDataset(datasetId) {
      await call(`/datasets/${encodeURIComponent(datasetId)}`, { method: "DELETE" }, f, token);
    },
  };
}
