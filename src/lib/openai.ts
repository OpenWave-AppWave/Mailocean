import { secret } from "@/lib/app-secrets";

const ENDPOINT = "https://api.openai.com/v1/responses";
const TIMEOUT_MS = 60_000;

export type AiOptions = { apiKey?: string; model?: string; fetch?: typeof fetch };
export type AiResult<T> = { ok: true; value: T } | { ok: false; error: "ai_not_configured" | "ai_failed" };

/**
 * One Responses API call with a strict JSON schema. `parse` validates the answer; anything unexpected is
 * "ai_failed". Logs carry the label and an HTTP status or error name only: answers can echo the input.
 */
export async function respond<T>(
  request: { label: string; instructions: string; input: unknown; schema: object; parse: (value: unknown) => T | null },
  options: AiOptions = {},
): Promise<AiResult<T>> {
  const apiKey = options.apiKey ?? (await secret("openai"));
  if (!apiKey) return { ok: false, error: "ai_not_configured" };
  try {
    const response = await (options.fetch ?? fetch)(ENDPOINT, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: options.model ?? (process.env.OPENAI_MODEL || "gpt-6-luna"),
        reasoning: { effort: "low" },
        // Personal data in the input: do not let the provider keep the response.
        store: false,
        instructions: request.instructions,
        input: JSON.stringify(request.input),
        text: { format: { type: "json_schema", name: request.label.replace(/\W/g, "_"), strict: true, schema: request.schema } },
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      console.error(`${request.label}: OpenAI answered ${response.status}`);
      return { ok: false, error: "ai_failed" };
    }
    const payload = (await response.json()) as { output?: { type: string; content?: { type: string; text?: string }[] }[] };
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
