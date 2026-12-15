import { describe, expect, it, vi } from "vitest";
import { describeImage, type DraftInput, draftSequence, rewriteStep } from "./ai-draft";

const MEME = "11111111-1111-4111-8111-111111111111";
const GUIDE = "22222222-2222-4222-8222-222222222222";
const input: DraftInput = {
  product: {
    name: "Audyt SEO",
    description: "Audyt techniczny strony",
    url: "https://example.com",
    benefits: null,
    leadMagnet: "Darmowa lista 10 błędów na ich stronie",
    proof: "Sklep X: +40% ruchu w 3 miesiące",
  },
  audience: "Sklepy internetowe",
  steps: 3,
  language: "pl",
  tone: "casual",
  personalLine: true,
  images: [{ id: MEME, name: "kot-czeka.jpg", alt: "Kot czeka przy telefonie", aiDescription: "Kot wpatrzony w telefon; pasuje do przypomnienia." }],
  pdfs: [{ id: GUIDE, name: "poradnik-seo.pdf" }],
  examples: [{ step: 1, subject: "pytanie", body: "Cześć, mam pomysł.", replyRate: 12.5, positiveRate: 5 }],
};
const answer = (payload: unknown) => ({
  ok: true,
  status: 200,
  json: async () => ({ output: [{ type: "reasoning" }, { type: "message", content: [{ type: "output_text", text: JSON.stringify(payload) }] }] }),
});
const fetchOf = (f: unknown) => f as typeof fetch;

describe("draftSequence", () => {
  it("sends product, tone, media descriptions and examples with a strict schema limited to library ids, and returns steps, variants and the value message", async () => {
    const fake = vi.fn(async () =>
      answer({
        steps: [
          {
            delayDays: 3,
            variants: [
              { subject: "audyt {{company|sklepu}}", body: "Dzień dobry,\n\n{{aiLine|Oglądałem Państwa sklep.}} Mam dla Państwa listę 10 błędów. Wysłać?", imageId: MEME },
              { subject: "10 błędów", body: "Dzień dobry, …", imageId: null },
            ],
          },
          { delayDays: 3, variants: [{ subject: "ignored", body: "Jeszcze jedno…", imageId: MEME }] },
          { delayDays: 4, variants: [{ subject: "", body: "Mam przestać pisać?", imageId: "not-in-library" }] },
        ],
        value: { body: "Dziękuję, i tak wysyłam poradnik.", imageId: null, attachmentId: GUIDE },
      }),
    );
    const result = await draftSequence(input, { apiKey: "test-key", model: "test-model", fetch: fetchOf(fake) });
    expect(result).toEqual({
      ok: true,
      steps: [
        {
          delayDays: 0,
          variants: [
            // No meme in the first message, even when the model asks for one.
            { subject: "audyt {{company|sklepu}}", body: "Dzień dobry,\n\n{{aiLine|Oglądałem Państwa sklep.}} Mam dla Państwa listę 10 błędów. Wysłać?", imageId: null },
            { subject: "10 błędów", body: "Dzień dobry, …", imageId: null },
          ],
        },
        { delayDays: 3, variants: [{ subject: "", body: "Jeszcze jedno…", imageId: MEME }] },
        { delayDays: 4, variants: [{ subject: "", body: "Mam przestać pisać?", imageId: null }] },
      ],
      value: { body: "Dziękuję, i tak wysyłam poradnik.", imageId: null, attachmentId: GUIDE },
    });
    const [, init] = fake.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.text.format).toMatchObject({ type: "json_schema", strict: true });
    expect(body.text.format.schema.properties.steps.items.properties.variants.items.properties.imageId.enum).toEqual([MEME, null]);
    expect(body.text.format.schema.properties.value.anyOf[0].properties.attachmentId.enum).toEqual([GUIDE, null]);
    expect(body.instructions).toMatch(/Hormozi/);
    expect(body.instructions).toMatch(/Spintax: \{option one\|option two\|option three\}/);
    expect(body.instructions).toMatch(/ONLY from product\.proof/);
    const sent = JSON.parse(body.input);
    expect(sent).toMatchObject({ product: input.product, personalLine: true, images: input.images, pdfs: [{ id: GUIDE, name: "poradnik-seo.pdf" }], examples: input.examples });
    // The casual tone's Polish greeting uses a condition and spintax, never an empty fallback.
    expect(sent.toneRules).toContain("{{#if firstName}}{Cześć|Hej} {{firstName}},{{else}}{Cześć|Hej},{{/if}}");
  });

  it("gives each tone its own register rules", async () => {
    const rules = new Set<string>();
    for (const tone of ["direct", "formal", "casual"] as const) {
      const fake = vi.fn(async () => answer({ steps: [{ delayDays: 0, variants: [{ subject: "x", body: "b", imageId: null }] }], value: null }));
      await draftSequence({ ...input, tone }, { apiKey: "k", model: "m", fetch: fetchOf(fake) });
      const [, init] = fake.mock.calls[0] as unknown as [string, RequestInit];
      rules.add(JSON.parse(JSON.parse(String(init.body)).input).toneRules);
    }
    expect([...rules].map((r) => r.match(/^Tone "(\w+)"/)?.[1])).toEqual(["direct", "formal", "casual"]);
  });

  it("accepts a draft without a value message", async () => {
    const fake = vi.fn(async () => answer({ steps: [{ delayDays: 0, variants: [{ subject: "x", body: "b", imageId: null }] }], value: null }));
    expect(await draftSequence(input, { apiKey: "k", model: "m", fetch: fetchOf(fake) })).toMatchObject({ ok: true, value: null });
  });

  it("maps provider errors and malformed output to ai_failed", async () => {
    const failing = vi.fn(async () => ({ ok: false, status: 429, json: async () => ({}) }));
    expect(await draftSequence(input, { apiKey: "k", model: "test-model", fetch: fetchOf(failing) })).toEqual({ ok: false, error: "ai_failed" });
    const tooLong = vi.fn(async () => answer({ steps: [{ delayDays: 0, variants: [{ subject: "x".repeat(300), body: "b", imageId: null }] }], value: null }));
    expect(await draftSequence(input, { apiKey: "k", model: "test-model", fetch: fetchOf(tooLong) })).toEqual({ ok: false, error: "ai_failed" });
    const thrown = vi.fn(async () => Promise.reject(new DOMException("timeout", "TimeoutError")));
    expect(await draftSequence(input, { apiKey: "k", model: "test-model", fetch: fetchOf(thrown) })).toEqual({ ok: false, error: "ai_failed" });
  });

  it("rewrites a step: keeps a follow-up in the thread and rejects malformed output", async () => {
    const step = { mode: "shorter" as const, step: 2, subject: "", body: "Długi tekst…", product: input.product };
    const fake = vi.fn(async () => answer({ subject: "nowy temat", body: "Krótszy tekst." }));
    expect(await rewriteStep(step, { apiKey: "k", model: "m", fetch: fetchOf(fake) })).toEqual({ ok: true, subject: "", body: "Krótszy tekst." });
    const [, init] = fake.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(JSON.parse(body.input)).toEqual(step);
    expect(body.text.format.schema.required).toEqual(["subject", "body"]);
    expect(await rewriteStep({ ...step, step: 1, subject: "stary" }, { apiKey: "k", model: "m", fetch: fetchOf(fake) })).toMatchObject({ subject: "nowy temat" });
    const empty = vi.fn(async () => answer({ subject: "", body: "" }));
    expect(await rewriteStep(step, { apiKey: "k", model: "m", fetch: fetchOf(empty) })).toEqual({ ok: false, error: "ai_failed" });
  });

  it("describes an image by sending it as a low-detail data URL with its name and alt text", async () => {
    const fake = vi.fn(async () => answer({ description: "  Kot czeka przy telefonie; pasuje do przypomnienia.  " }));
    const image = { name: "kot.png", alt: "Kot", contentType: "image/png", data: Buffer.from([1, 2, 3]) };
    expect(await describeImage(image, "pl", { apiKey: "k", model: "m", fetch: fetchOf(fake) })).toEqual({ ok: true, description: "Kot czeka przy telefonie; pasuje do przypomnienia." });
    const [, init] = fake.mock.calls[0] as unknown as [string, RequestInit];
    const [message] = JSON.parse(String(init.body)).input;
    expect(message.content).toEqual([
      { type: "input_text", text: JSON.stringify({ language: "Polish", name: "kot.png", alt: "Kot" }) },
      { type: "input_image", detail: "low", image_url: "data:image/png;base64,AQID" },
    ]);
    const missing = vi.fn();
    expect(await describeImage(image, "en", { apiKey: "", fetch: fetchOf(missing) })).toEqual({ ok: false, error: "ai_not_configured" });
    expect(missing).not.toHaveBeenCalled();
  });

  it("reports a missing key without calling out", async () => {
    const fake = vi.fn();
    expect(await draftSequence(input, { apiKey: "", fetch: fetchOf(fake) })).toEqual({ ok: false, error: "ai_not_configured" });
    expect(fake).not.toHaveBeenCalled();
  });
});

describe("withoutForeignLinks", () => {
  it("keeps the product link and drops every other one", async () => {
    const { withoutForeignLinks } = await import("./ai-draft");
    expect(withoutForeignLinks("See https://example.com/ and reply at http://evil.example/x or www.evil.example.", "https://example.com")).toBe("See https://example.com/ and reply at or ");
    expect(withoutForeignLinks("Visit https://evil.example now", null)).toBe("Visit now");
  });
});
