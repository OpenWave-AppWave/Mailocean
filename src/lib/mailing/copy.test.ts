import { expect, it, vi } from "vitest";
import { cleanDoc, type MailNode } from "./content";
import { type CopyInput, writeCopy } from "./copy";
import { READY_IDS, readyTemplate } from "./ready-templates";

const words = (text: string, href?: string): MailNode => ({ type: "text", text, ...(href && { marks: [{ type: "link", attrs: { href } }] }) });
const IMAGE = "/api/media/11111111-1111-4111-8111-111111111111";
const doc: MailNode = {
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 1 }, content: [words("Nagłówek")] },
    { type: "paragraph", content: [words("Zobacz "), words("regulamin", "https://sklep.example/regulamin"), words(".")] },
    { type: "image", attrs: { src: IMAGE, alt: "", width: 300 } },
    { type: "button", attrs: { href: "https://sklep.example/oferta" }, content: [words("Kliknij")] },
  ],
};
const input = (over: Partial<CopyInput> = {}): CopyInput => ({ stream: "marketing", locale: "pl", tone: "casual", topic: "Nowa kawa z Etiopii", brand: "Kawiarnia", product: null, subject: "Temat", preheader: "", doc, ...over });
const says = (payload: unknown) => vi.fn<(url: string, init: { body: string }) => Promise<Response>>(async () => Response.json({ output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(payload) }] }] }));
const write = (payload: unknown, over: Partial<CopyInput> = {}) => {
  const fake = says(payload);
  return { fake, result: writeCopy(input(over), { apiKey: "k", model: "m", fetch: fake as unknown as typeof fetch }) };
};

it("changes the words and keeps layout, pictures and every address", async () => {
  const { fake, result } = write({ subject: "Nowa kawa", preheader: "Z Etiopii", texts: [{ id: 0, text: "Kawa z Etiopii" }, { id: 1, text: "Cześć {{firstName|Ty}}, mamy **nową** kawę.\nPrzeczytaj [zasady](1)." }, { id: 2, text: "Zobacz kawę" }] });
  const made = await result;
  if (!made.ok) throw new Error(made.error);
  expect(made).toMatchObject({ subject: "Nowa kawa", preheader: "Z Etiopii" });
  expect(made.doc.content).toEqual([
    { type: "heading", attrs: { level: 1 }, content: [words("Kawa z Etiopii")] },
    { type: "paragraph", content: [words("Cześć {{firstName|Ty}}, mamy "), { type: "text", text: "nową", marks: [{ type: "bold" }] }, words(" kawę."), { type: "hardBreak" }, words("Przeczytaj "), words("zasady", "https://sklep.example/regulamin"), words(".")] },
    doc.content![2],
    { type: "button", attrs: { href: "https://sklep.example/oferta" }, content: [words("Zobacz kawę")] },
  ]);
  // The draft on the screen is another object, and the model never sees an address.
  expect(doc.content![0].content![0].text).toBe("Nagłówek");
  expect(fake.mock.calls[0][1].body).not.toContain("sklep.example");
});

it("lets no address, unknown variable or loose brace of the model into the message", async () => {
  const { result } = write({
    subject: "Zobacz https://zly.example\nBcc: x",
    preheader: "{{secret}} {{firstName|hej}} {x}",
    texts: [{ id: 0, text: "Wejdź na www.zly.example/a i https://zly.example" }, { id: 1, text: "[tu](7) [tam](https://zly.example) pisz na ktos@zly.example {{password|hasło}}" }, { id: 2, text: "  " }, { id: 99, text: "nikt" }],
  });
  const made = await result;
  if (!made.ok) throw new Error(made.error);
  const all = JSON.stringify(made);
  expect(all).not.toMatch(/zly\.example|password|secret/);
  expect(made.subject).toBe("Zobacz Bcc: x");
  expect(made.preheader).toBe("{{firstName|hej}} x");
  expect(made.doc.content![0].content).toEqual([words("Wejdź na i")]);
  // The paragraph lost its link and the button has no words: both stay as they were.
  expect(made.doc.content!.slice(1)).toEqual(doc.content!.slice(1));
  expect(cleanDoc(made.doc).ok).toBe(true);
});

it("keeps the old words where pieces make up an address, except a site the member named", async () => {
  for (const text of ["ht{tps://zly.example/a", "https:/{{x|/zly.example/a}}", "https:/[/zly.example](9)", "Wejdź na zly.example/a", "Pisz: ktos@zly.example"]) {
    const made = await write({ subject: text, preheader: text, texts: [{ id: 0, text }] }).result;
    if (!made.ok) throw new Error(made.error);
    expect([made.subject, made.doc.content![0]], text).toEqual(["Temat", doc.content![0]]);
  }
  const named = await write({ subject: "Nowości z kawa.example", preheader: "", texts: [{ id: 0, text: "To m.in. kawa.example, np. {{firstName|**miła** osoba}}" }] }, { topic: "Kawa.example ma nową kawę" }).result;
  expect(named).toMatchObject({ ok: true, subject: "Nowości z kawa.example" });
  expect(named.ok && named.doc.content![0].content).toEqual([words("To m.in. kawa.example, np. {{firstName|miła osoba}}")]);
});

it("gives transactional mail only the values it has, and says when it cannot", async () => {
  const { result } = write({ subject: "{{orderNumber}} {{firstName|x}}", preheader: "", texts: [] }, { stream: "transactional", subject: "Zamówienie {{orderNumber}}" });
  expect(await result).toMatchObject({ ok: true, subject: "{{orderNumber}} x" });
  expect(await write({ nonsense: true }).result).toEqual({ ok: false, error: "ai_failed" });
  expect(await write({}, { doc: { type: "doc", content: [doc.content![2]] } }).result).toEqual({ ok: false, error: "content_empty" });
});

it("takes every ready template, whole", async () => {
  for (const id of READY_IDS) {
    const { stream, content } = readyTemplate(id, "pl", "https://sklep.example");
    const { fake, result } = write({ subject: "", preheader: "", texts: [] }, { stream, ...content });
    expect(await result, id).toMatchObject({ ok: true, subject: content.subject, doc: content.doc });
    expect(JSON.parse(JSON.parse(fake.mock.calls[0][1].body).input).texts.length, id).toBeGreaterThan(2);
  }
});
