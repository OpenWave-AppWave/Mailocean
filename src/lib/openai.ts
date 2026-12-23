import { aiModel, secret } from "@/lib/app-secrets";
import { readJson } from "@/lib/read-capped";

const ENDPOINT = "https://api.openai.com/v1/responses";
const TIMEOUT_MS = 60_000;

export type AiOptions = { apiKey?: string; model?: string; fetch?: typeof fetch };
export type AiResult<T> = { ok: true; value: T } | { ok: false; error: "ai_not_configured" | "ai_failed" };

/**
 * One Responses API call with a strict JSON schema. `parse` validates the answer; anything unexpected is
 * "ai_failed". Logs carry the label and an HTTP status or error name only: answers can echo the input.
 * `images` go along with the input as data URLs (vision models), at low detail to keep the cost small.
 */
export async function respond<T>(
  request: { label: string; instructions: string; input: unknown; images?: { contentType: string; data: Buffer }[]; schema: object; parse: (value: unknown) => T | null },
  options: AiOptions = {},
): Promise<AiResult<T>> {
  const apiKey = options.apiKey ?? (await secret("openai"));
  if (!apiKey) return { ok: false, error: "ai_not_configured" };
  try {
    const response = await (options.fetch ?? fetch)(ENDPOINT, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: options.model ?? (await aiModel()),
        reasoning: { effort: "low" },
        // Personal data in the input: do not let the provider keep the response.
        store: false,
        instructions: request.instructions,
        input: request.images?.length
          ? [
              {
                role: "user",
                content: [
                  { type: "input_text", text: JSON.stringify(request.input) },
                  ...request.images.map((image) => ({ type: "input_image", detail: "low", image_url: `data:${image.contentType};base64,${image.data.toString("base64")}` })),
                ],
              },
            ]
          : JSON.stringify(request.input),
        text: { format: { type: "json_schema", name: request.label.replace(/\W/g, "_"), strict: true, schema: request.schema } },
      }),
      // Personal data goes to this address and no other.
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      console.error(`${request.label}: OpenAI answered ${response.status}`);
      return { ok: false, error: "ai_failed" };
    }
    // One structured answer (plus reasoning items): far below this.
    const payload = (await readJson(response, 2_000_000)) as { output?: { type: string; content?: { type: string; text?: string }[] }[] };
    const text = payload.output?.flatMap((item) => (item.type === "message" ? (item.content ?? []) : [])).find((c) => c.type === "output_text")?.text;
    const value = request.parse(JSON.parse(text ?? "null"));
    if (value === null) {
      console.error(`${request.label}: response did not match the schema`);
      return { ok: false, error: "ai_failed" };
    }
    return { ok: true, value };
  } catch (error) {
    console.error(`${request.label}: request failed (${error instanceof Error ? error.name : "unknown"})`);
    return { ok: false, error: "ai_failed" };
  }
}

// Families that cannot answer text requests through the Responses API with a JSON schema, and "-pro" models,
// which would multiply the cost of every background AI job.
const NOT_TEXT = /(audio|realtime|tts|transcribe|whisper|dall-e|image|embedding|moderation|search|davinci|babbage|instruct|-pro\b)/;
const LIST_TTL_MS = 5 * 60_000;
let listCache: { key: string; models: string[]; at: number } | undefined;

/** Ids of models that can answer text requests, newest names first. */
export function textModels(ids: unknown[]) {
  return ids
    .filter((id): id is string => typeof id === "string" && /^(gpt-|o\d|chatgpt-)/.test(id) && !NOT_TEXT.test(id))
    .sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
}

/**
 * Text models on the account, newest names first; null when OpenAI cannot be asked (no key, refused, down).
 * Kept 5 minutes per key, so page loads do not each call OpenAI; a slow answer gives up after 3 s.
 */
export async function listModels(f: typeof fetch = fetch): Promise<string[] | null> {
  const apiKey = await secret("openai");
  if (!apiKey) return null;
  if (listCache && listCache.key === apiKey && Date.now() - listCache.at < LIST_TTL_MS) return listCache.models;
  try {
    const response = await f("https://api.openai.com/v1/models", { headers: { Authorization: `Bearer ${apiKey}` }, redirect: "error", signal: AbortSignal.timeout(3_000) });
    if (!response.ok) return null;
    // A few hundred model ids.
    const payload = (await readJson(response, 1_000_000)) as { data?: { id?: unknown }[] };
    const models = textModels(Array.isArray(payload.data) ? payload.data.map((m) => m.id) : []);
    listCache = { key: apiKey, models, at: Date.now() };
    return models;
  } catch {
    return null;
  }
}

/** One tiny request with the same options the app uses, so a model that cannot serve them is never chosen. */
export async function checkModel(model: string, f?: typeof fetch) {
  const result = await respond(
    {
      label: "model-check",
      instructions: "Answer with ok set to true.",
      input: "ping",
      schema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"], additionalProperties: false },
      parse: (value) => (typeof value === "object" && value !== null && "ok" in value ? true : null),
    },
    { model, fetch: f },
  );
  return result.ok;
}
