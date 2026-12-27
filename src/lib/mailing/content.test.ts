import { expect, it } from "vitest";
import { DEFAULT_LOOK } from "./brand-look";
import { cleanDoc, contentVariables, imagesOf, isLinkAllowed, MAX_DOC_BYTES, type MailNode, nodes, placesLedTo, variablesIn } from "./content";
import { READY_IDS, readyTemplate } from "./ready-templates";
import { fill, placesIn, type RenderBrand, renderMail } from "./render";

const IMAGE = "/api/media/0b9f6a52-3c1d-4e8f-9a77-1c2d3e4f5a6b";
const doc = (...content: unknown[]) => ({ type: "doc", content });
const para = (text: string, ...marks: unknown[]) => ({ type: "paragraph", content: [{ type: "text", text, marks }] });
const brand: RenderBrand = { name: "Sklep <Morze>", look: DEFAULT_LOOK, logo: null, website: "https://shop.example.com", company: "Morze sp. z o.o.", address: "ul. Portowa 1\n80-001 Gdańsk", locale: "pl" };
const render = (content: MailNode, over: Partial<RenderBrand> = {}, stream: "marketing" | "transactional" = "marketing") => renderMail({ doc: content, subject: "Temat {{firstName|x}}", preheader: "", brand: { ...brand, ...over }, stream, imageUrl: (id) => `https://mail.example.com/i/${id}` });
const cleaned = (raw: unknown) => {
  const result = cleanDoc(raw);
  if (!result.ok) throw new Error(result.error);
  return result.doc;
};

it("allows only links that cannot run code or hide where they lead", () => {
  for (const good of ["https://shop.example.com/o?id=1", "https://shop.example.com/o/{{orderNumber}}", "{{orderUrl}}", "mailto:hi@example.com", "tel:+48600100200", "{{orderUrl|https://example.com}}", "mailto:hi@example.com?subject=Nr%20{{number}}&body=x"]) expect(isLinkAllowed(good), good).toBe(true);
  for (const bad of ["javascript:alert(1)", " javascript:alert(1)", "JaVaScRiPt:x", "data:text/html,x", "http://example.com", "//example.com", "/orders", "https://a@b.example", "https://localhost", "https://{{host}}/x", "https://shop.{{x}}.example/", "{{a}}{{b}}", "{{a}}/x", "mailto:hi@shop.{{x}}", "mailto:hi@shop.example{{x}}", "mailto:{{x}}@shop.example", "mailto:hi@shop.example?bcc={{x}}", "mailto:hi@shop.example?subject=a?b&bcc={{x}}", "mailto:hi@shop.example?subject=a&cc=b@c.example", "mailto:hi@localhost", "tel:+48{{x}}", "{{a|javascript:x}}", 'https://e.example/"onclick', "https://e.example/\nx", "", "#"]) expect(isLinkAllowed(bad), bad).toBe(false);
});

it("finds every place a message leads to", () => {
  const led = (...content: unknown[]) => [...placesLedTo(cleaned(doc(...content)))].sort();
  expect(led(para("Write to jan.nowak@h.example.com or see i.example.com/a.html. At 10.30 for 5.99. Thanks."))).toEqual(["h.example.com", "i.example.com"]);
  expect(led(para("https://shop.example.com/index.html"))).toEqual(["shop.example.com"]);
  expect(led({ type: "paragraph", content: [{ type: "text", text: "half", marks: [{ type: "bold" }] }, { type: "text", text: ".example.com" }] })).toEqual(["half.example.com"]);
  const link = (href: string) => para("x", { type: "link", attrs: { href } });
  expect([...placesLedTo(cleaned(doc(link("https://A.example.com/o?u=1"), link("{{orderUrl|https://b.example.com/x}}"), link("mailto:hi@c.example.com?subject=a"), link("tel:+48600100200"), { type: "button", attrs: { href: "https://d.example.com", align: "left" }, content: [{ type: "text", text: "Go" }] }, para("See https://e.example.com/a, www.f.example.com or {{name|https://g.example.com}}"))))].sort()).toEqual(["a.example.com", "b.example.com", "c.example.com", "d.example.com", "e.example.com", "g.example.com", "tel:+48600100200", "www.f.example.com"]);
});

it("rebuilds a document from known elements and drops everything else about them", () => {
  const made = cleaned(doc({ type: "heading", attrs: { level: 9, align: "center", style: "position:fixed", onclick: "x" }, content: [{ type: "text", text: "A\u0000\nB", marks: [{ type: "bold" }, { type: "bold" }, { type: "textStyle", attrs: { color: "red" } }] }] }, { type: "image", attrs: { src: IMAGE, width: 9000, alt: "Łódź" } }));
  expect(made).toEqual({ type: "doc", content: [{ type: "heading", attrs: { align: "center", level: 2 }, content: [{ type: "text", text: "A  B", marks: [{ type: "bold" }] }] }, { type: "image", attrs: { src: IMAGE, alt: "Łódź", width: 560 } }] });
  expect(imagesOf(made)).toEqual([IMAGE.slice(-36)]);
});

it("refuses what a message must not hold, and says why", () => {
  const cases: [unknown, string][] = [
    [null, "content_invalid"],
    [{ type: "paragraph" }, "content_invalid"],
    [doc(), "content_empty"],
    [doc({ type: "script" }), "content_invalid"],
    [doc({ type: "constructor" }), "content_invalid"],
    [doc({ type: "text", text: "loose" }), "content_invalid"],
    [doc({ type: "columns", content: [{ type: "column", content: [] }] }), "content_invalid"],
    [doc({ type: "columns", content: [{ type: "column", content: [{ type: "columns" }] }, { type: "column" }] }), "content_invalid"],
    [doc({ type: "image", attrs: { src: "https://tracker.example/x.gif" } }), "image_invalid"],
    [doc({ type: "image", attrs: { src: `${IMAGE}/../x` } }), "image_invalid"],
    [doc({ type: "button", attrs: { href: "javascript:alert(1)" } }), "link_invalid"],
    [doc(para("x", { type: "link", attrs: { href: "data:text/html,x" } })), "link_invalid"],
    [doc(para("x".repeat(MAX_DOC_BYTES))), "content_too_large"],
    [doc(...Array.from({ length: 3001 }, () => ({ type: "horizontalRule" }))), "content_too_large"],
  ];
  for (const [raw, error] of cases) expect(cleanDoc(raw)).toEqual({ ok: false, error });
  let deep: unknown = para("x");
  for (let i = 0; i < 20; i++) deep = { type: "blockquote", content: [deep] };
  expect(cleanDoc(doc(deep))).toEqual({ ok: false, error: "content_too_large" });
});

it("finds variables in text, links and subjects, and those cut in two by formatting", () => {
  const made = cleaned(doc({ type: "paragraph", content: [{ type: "text", text: "{{first" }, { type: "text", text: "Name}} i {{city|Gdynia}}", marks: [{ type: "bold" }] }] }, { type: "button", attrs: { href: "{{orderUrl}}" }, content: [{ type: "text", text: "Ok" }] }));
  const { variables, broken } = contentVariables(made, "Nr {{ number }}");
  expect(variables).toEqual([{ name: "number", fallback: undefined }, { name: "city", fallback: "Gdynia" }, { name: "orderUrl", fallback: undefined }]);
  expect(broken).toHaveLength(2);
});

it("escapes a value for the place it stands in, in HTML and in plain text", () => {
  const made = render(cleaned(doc(para("Cześć {{name|„Ty” & <ja>}}"), { type: "button", attrs: { href: "https://shop.example.com/o?n={{number}}" }, content: [{ type: "text", text: "Otwórz" }] }, para("tu", { type: "link", attrs: { href: "{{orderUrl}}" } }))));
  const values = new Map([["name", "<img src=x onerror=alert(1)>"], ["number", 'a&b="1" {{name}}'], ["orderUrl", 'https://shop.example.com/"><script>'], ["unsubscribeUrl", "https://mail.example.com/u/t"]]);
  const html = fill(made.html, values, "html");
  expect(html.missing).toEqual([]);
  expect(html.out).not.toMatch(/<img|<script|\{\{/);
  expect(html.out).toContain("Cześć &lt;img src=x onerror=alert(1)&gt;");
  expect(html.out).toContain('href="https://shop.example.com/o?n=a%26b%3D%221%22%20%7B%7Bname%7D%7D"');
  const text = fill(made.text, values, "text").out;
  expect(text).toContain("Cześć <img src=x onerror=alert(1)>");
  expect(text).toContain("Otwórz: https://shop.example.com/o?n=a%26b");
  // Without a value the fallback, already escaped; a script never becomes a link.
  const empty = fill(made.html, new Map([["orderUrl", "javascript:alert(1)"]]), "html");
  expect(empty.out).toContain("Cześć „Ty” &amp; &lt;ja&gt;");
  expect(empty.out).not.toContain("javascript:");
  expect(empty.missing.sort()).toEqual(["number", "orderUrl", "unsubscribeUrl"]);
});

it("does not let written-out braces become a place for a value", () => {
  const made = render(cleaned(doc({ type: "paragraph", content: [{ type: "text", text: "{" }, { type: "text", text: "{@x}" }, { type: "text", text: "}" }] })), { company: "{{@y}}" });
  expect([...placesIn(made.html)].sort()).toEqual(["firstName", "unsubscribeUrl"]);
  // Plain text of the document keeps them, and `makeContent` refuses such a message; the brand's own lines are parted.
  expect([...placesIn(made.text)].sort()).toEqual(["unsubscribeUrl", "x"]);
});

it("stops when values would make a message endless", () => {
  const { html } = render(cleaned(doc(para("{{a}} ".repeat(300)))));
  expect(fill(html, new Map([["a", "x"]]), "html").tooLarge).toBe(false);
  const { out, tooLarge } = fill(html, new Map([["a", '"'.repeat(10_000)]]), "html");
  expect(tooLarge).toBe(true);
  expect(out.length).toBeLessThan(2_000_000);
  expect(contentVariables(cleaned(doc(para("{{a}} ".repeat(301))))).tooMany).toBe(true);
});

it("puts the footer and the way out under newsletters, and only the company under transactional mail", () => {
  const content = cleaned(doc(para("Treść")));
  const marketing = render(content);
  expect(marketing.html).toContain('href="{{@unsubscribeUrl}}"');
  expect(marketing.html).toContain("Morze sp. z o.o.<br>ul. Portowa 1<br>80-001 Gdańsk");
  expect(marketing.html).toContain("Sklep &lt;Morze&gt;");
  expect(marketing.text).toContain("Wypisz mnie: {{@unsubscribeUrl}}");
  const transactional = render(content, {}, "transactional");
  expect(transactional.html + transactional.text).not.toContain("unsubscribe");
  expect(transactional.text).toContain("ul. Portowa 1");
});

it("loads images from the public address and keeps the size of a column", () => {
  const image = { type: "image", attrs: { src: IMAGE, width: 560, alt: 'A "b"' } };
  const { html, text } = render(cleaned(doc(image, { type: "columns", content: [{ type: "column", content: [image] }, { type: "column", content: [para("x")] }] })));
  expect(html).toContain(`src="https://mail.example.com/i/${IMAGE.slice(-36)}" alt="A &quot;b&quot;" width="520"`);
  expect(html).toContain('width="250" style="display:inline-block;width:250px');
  expect(text).toContain('[A "b"]');
});

it("has ready templates that pass the same checks, in both languages and any look", () => {
  const dark = { background: "#101820", surface: "#1b2733", text: "#f5f5f5", accent: "#ffd166", buttonText: "#101820", font: "georgia", radius: 0 };
  for (const id of READY_IDS) {
    for (const locale of ["pl", "en"] as const) {
      const { content, values = [], stream, key } = readyTemplate(id, locale, "https://shop.example.com");
      const made = cleaned(content.doc);
      expect(made, id).toEqual(content.doc);
      const { variables, broken } = contentVariables(made, content.subject, content.preheader);
      expect(broken, id).toEqual([]);
      // A newsletter uses what we know of a contact; a transactional one names what the API has to send.
      const known = new Set(stream === "marketing" ? ["firstName"] : values.map((v) => v.name));
      expect(variables.filter((v) => !known.has(v.name)), id).toEqual([]);
      expect(Boolean(key), id).toBe(stream === "transactional");
      for (const v of values) expect(v.type === "link" ? isLinkAllowed(v.example) : v.example, id).toBeTruthy();
      for (const look of [DEFAULT_LOOK, dark]) {
        const { html, text } = render(made, { look, locale }, stream);
        const filled = new Map([...values.map((v) => [v.name, v.example] as const), ["unsubscribeUrl", "https://mail.example.com/u/t"] as const]);
        for (const [part, format] of [[html, "html"], [text, "text"]] as const) {
          const { out, missing } = fill(part, filled, format);
          expect(missing, id).toEqual([]);
          expect(out, id).not.toMatch(/\{\{|undefined|\*\*/);
        }
      }
      if (locale === "en") expect(JSON.stringify(content), id).not.toMatch(/[ąćęłńóśźż]/i);
    }
  }
});

it("takes time in step with the size, also for text made to be slow", () => {
  const long = ["{{".repeat(90_000), `{{a|${"x".repeat(180_000)}`, "{{a ".repeat(45_000), `{{${"a".repeat(180_000)}}}`, `https://e.example/${"{{a|b}}".repeat(200)}`.repeat(10)];
  for (const text of long) {
    const before = process.cpuUsage();
    variablesIn(text);
    fill(text, new Map(), "html");
    isLinkAllowed(text);
    contentVariables({ type: "doc", content: [{ type: "text", text }] });
    expect(process.cpuUsage(before).user / 1000, text.slice(0, 20)).toBeLessThan(250);
  }
  const big = doc(...Array.from({ length: 1100 }, () => para("{{firstName|x}} ".repeat(5))));
  const before = process.cpuUsage();
  expect([...nodes(cleaned(big))].length).toBeGreaterThan(2000);
  render(cleaned(big));
  expect(process.cpuUsage(before).user / 1000).toBeLessThan(1000);
});
