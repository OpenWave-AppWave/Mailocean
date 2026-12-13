import { describe, expect, it, vi } from "vitest";
import { type DraftInput, draftSequence } from "./ai-draft";

const input: DraftInput = {
  product: { name: "Audyt SEO", description: "Audyt techniczny strony", url: "https://example.com", benefits: null },
  audience: "Sklepy internetowe",
  steps: 2,
  language: "pl",
};
const answer = (steps: unknown) => ({
  ok: true,
  status: 200,
  json: async () => ({ output: [{ type: "reasoning" }, { type: "message", content: [{ type: "output_text", text: JSON.stringify({ steps }) }] }] }),
});

describe("draftSequence", () => {
  it("sends only product and audience data with a strict schema and returns the steps", async () => {
    const fake = vi.fn(async () => answer([
      { delayDays: 3, subject: "Audyt dla {{company}}", body: "{{firstName|Dzień dobry}}, …" },
      { delayDays: 4, subject: "", body: "Wracam z pytaniem…" },
    ]));
    const result = await draftSequence(input, { apiKey: "test-key", model: "test-model", fetch: fake as unknown as typeof fetch });
    expect(result).toEqual({
      ok: true,
      steps: [
        { delayDays: 0, subject: "Audyt dla {{company}}", body: "{{firstName|Dzień dobry}}, …" },
        { delayDays: 4, subject: "", body: "Wracam z pytaniem…" },
      ],
    });
    const [url, init] = fake.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.openai.com/v1/responses");
    const body = JSON.parse(String(init.body));
    expect(body.text.format).toMatchObject({ type: "json_schema", strict: true });
    expect(JSON.parse(body.input)).toEqual({ language: "Polish", steps: 2, product: input.product, audience: input.audience });
  });

  it("maps provider errors and malformed output to ai_failed", async () => {
    const failing = vi.fn(async () => ({ ok: false, status: 429, json: async () => ({}) }));
    expect(await draftSequence(input, { apiKey: "k", model: "test-model", fetch: failing as unknown as typeof fetch })).toEqual({ ok: false, error: "ai_failed" });
    const tooLong = vi.fn(async () => answer([{ delayDays: 0, subject: "x".repeat(300), body: "b" }]));
    expect(await draftSequence(input, { apiKey: "k", model: "test-model", fetch: tooLong as unknown as typeof fetch })).toEqual({ ok: false, error: "ai_failed" });
    const thrown = vi.fn(async () => Promise.reject(new DOMException("timeout", "TimeoutError")));
    expect(await draftSequence(input, { apiKey: "k", model: "test-model", fetch: thrown as unknown as typeof fetch })).toEqual({ ok: false, error: "ai_failed" });
  });

  it("reports a missing key without calling out", async () => {
    const fake = vi.fn();
    expect(await draftSequence(input, { apiKey: "", fetch: fake as unknown as typeof fetch })).toEqual({ ok: false, error: "ai_not_configured" });
    expect(fake).not.toHaveBeenCalled();
  });
});
