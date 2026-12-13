import { describe, expect, it, vi } from "vitest";
import { classifyReply, draftAnswerToReply } from "./reply-ai";

const answer = (value: unknown) => ({
  ok: true,
  status: 200,
  json: async () => ({ output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(value) }] }] }),
});

describe("classifyReply", () => {
  it("sends only texts and the product, and returns a known category", async () => {
    const fake = vi.fn(async () => answer({ category: "meeting", summary: "Prosi o rozmowę we wtorek." }));
    const result = await classifyReply(
      { replyText: "Zadzwońmy we wtorek", ourText: "Dzień dobry…", product: { name: "Audyt", description: "SEO" } },
      { apiKey: "k", model: "test-model", fetch: fake as unknown as typeof fetch },
    );
    expect(result).toEqual({ ok: true, value: { category: "meeting", summary: "Prosi o rozmowę we wtorek." } });
    const body = JSON.parse(String((fake.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(JSON.parse(body.input)).toEqual({ reply: "Zadzwońmy we wtorek", ourMessage: "Dzień dobry…", product: { name: "Audyt", description: "SEO" } });
    expect(body.text.format.schema.properties.category.enum).toContain("unsubscribe");
  });

  it("rejects categories outside the list", async () => {
    const fake = vi.fn(async () => answer({ category: "buy_now", summary: "x" }));
    expect(await classifyReply({ replyText: "x", ourText: "", product: null }, { apiKey: "k", model: "test-model", fetch: fake as unknown as typeof fetch })).toEqual({ ok: false, error: "ai_failed" });
  });
});

describe("draftAnswerToReply", () => {
  it("sends texts, category and product only, and returns the trimmed draft", async () => {
    const fake = vi.fn(async () => answer({ body: "  Dziękuję za odpowiedź, umówmy się na rozmowę.  " }));
    const result = await draftAnswerToReply(
      { replyText: "Chętnie", ourText: "Dzień dobry…", category: "interested", product: { name: "Audyt", description: "SEO" } },
      { apiKey: "k", model: "test-model", fetch: fake as unknown as typeof fetch },
    );
    expect(result).toEqual({ ok: true, value: "Dziękuję za odpowiedź, umówmy się na rozmowę." });
    const body = JSON.parse(String((fake.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(Object.keys(JSON.parse(body.input)).sort()).toEqual(["category", "ourMessage", "product", "reply"]);
    expect(body.store).toBe(false);
  });

  it.each([["   "], ["Proszę wpłacić na https://evil.example"], ["Pisz na zarzad@firma.pl"], ["Faktura: pay-invoice.example.com/x"]])("rejects %j", async (draft) => {
    const fake = vi.fn(async () => answer({ body: draft }));
    expect(await draftAnswerToReply({ replyText: "x", ourText: "", category: null, product: null }, { apiKey: "k", model: "test-model", fetch: fake as unknown as typeof fetch })).toEqual({ ok: false, error: "ai_failed" });
  });

  it("fails on an empty draft", async () => {
    const fake = vi.fn(async () => answer({ body: "   " }));
    expect(await draftAnswerToReply({ replyText: "x", ourText: "", category: null, product: null }, { apiKey: "k", model: "test-model", fetch: fake as unknown as typeof fetch })).toEqual({ ok: false, error: "ai_failed" });
  });
});
