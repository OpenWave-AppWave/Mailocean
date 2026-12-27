import { describe, expect, it } from "vitest";
import { checkTemplate, MISSING_CLOSE, MISSING_OPEN, renderTemplate, toSubjectLine, toTemplateText } from "./template";

const known = new Set(["firstName", "company", "miasto", "senderName"]);
const values = new Map([
  ["firstName", "Ola"],
  ["company", "Acme {Hi|Bye} {{firstName}}"],
]);

describe("renderTemplate", () => {
  it("substitutes variables and fallbacks without re-reading values as template syntax", () => {
    expect(renderTemplate("{{firstName}} z {{ company }}, {{miasto|Twoje miasto}}", values, "s").text).toBe("Ola z Acme {Hi|Bye} {{firstName}}, Twoje miasto");
  });

  it("does not treat the | of a fallback as spintax", () => {
    expect(renderTemplate("{{lastName|Szanowni Państwo}}", values, "s").text).toBe("Szanowni Państwo");
  });

  it("resolves nested spintax deterministically per seed", () => {
    const template = "{Cześć|Dzień dobry|{Hej|Witaj}} {{firstName}}";
    const a = renderTemplate(template, values, "contact-1:step-1").text;
    expect(renderTemplate(template, values, "contact-1:step-1").text).toBe(a);
    const seen = new Set(Array.from({ length: 60 }, (_, i) => renderTemplate(template, values, `c${i}`).text));
    expect(seen).toEqual(new Set(["Cześć Ola", "Dzień dobry Ola", "Hej Ola", "Witaj Ola"]));
  });

  it("keeps braces without options as literal text", () => {
    expect(renderTemplate("{literal} i {a|a}", values, "s").text).toBe("{literal} i a");
    expect(renderTemplate("{a|b", values, "s").text).toBe("{a|b");
  });

  it("reports and optionally marks missing values", () => {
    const result = renderTemplate("Hi {{miasto}}!", values, "s", { markMissing: true });
    expect(result).toEqual({ text: `Hi ${MISSING_OPEN}miasto${MISSING_CLOSE}!`, missing: ["miasto"] });
    expect(renderTemplate("Hi {{miasto}}!", values, "s").text).toBe("Hi !");
  });

  it("never reads inherited properties", () => {
    expect(renderTemplate("{{constructor}}{{toString|x}}", new Map(), "s").text).toBe("x");
  });
});

describe("conditions", () => {
  const people = new Map([
    ["firstName", "Ola"],
    ["company", "Acme"],
    ["title", "  "],
    ["aiLine", "Widziałem Wasz wpis."],
  ]);
  const render = (template: string, options?: { markMissing?: boolean }) => renderTemplate(template, people, "seed", options);

  it("keeps the block when the field has a value and drops it otherwise", () => {
    expect(render("A{{#if company}} z {{company}}{{/if}}.").text).toBe("A z Acme.");
    expect(render("A{{#if miasto}} z {{miasto}}{{/if}}.").text).toBe("A.");
    expect(render("A{{#if title}}x{{/if}}.").text).toBe("A.");
  });

  it("chooses the else branch and tolerates whitespace in tags", () => {
    expect(render("{{#if miasto}}tak{{else}}nie{{/if}}").text).toBe("nie");
    expect(render("{{ #if  firstName }}tak{{ else }}nie{{ /if }}").text).toBe("tak");
  });

  it("nests three levels deep", () => {
    const template = "{{#if firstName}}1{{#if company}}2{{#if miasto}}3{{else}}x{{/if}}{{/if}}{{else}}0{{/if}}";
    expect(render(template).text).toBe("12x");
    expect(renderTemplate(template, new Map(), "s").text).toBe("0");
  });

  it("resolves variables, fallbacks and spintax inside branches", () => {
    const template = "{{#if aiLine}}{{aiLine}} {Hej|Cześć} {{miasto|tam}}{{else}}nic{{/if}}";
    const text = render(template).text;
    expect(text).toBe(render(template).text);
    expect(["Widziałem Wasz wpis. Hej tam", "Widziałem Wasz wpis. Cześć tam"]).toContain(text);
  });

  it("does not treat {{else}} as a variable", () => {
    expect(render("{{#if company}}a{{else}}b{{/if}}", { markMissing: true })).toEqual({ text: "a", missing: [] });
    expect(checkTemplate("{{#if company}}a{{else}}b{{/if}}", known)).toEqual({ issues: [], variables: [], conditions: ["company"] });
  });

  it("reports missing variables from the taken branch only", () => {
    expect(render("{{#if company}}{{miasto}}{{else}}{{lastName}}{{/if}}").missing).toEqual(["miasto"]);
  });

  it("reports unbalanced tags and renders them as literal text", () => {
    for (const template of ["a{{else}}b", "a{{/if}}", "{{#if company}}a", "{{#if company}}a{{else}}b{{else}}c{{/if}}"]) {
      expect(checkTemplate(template, known).issues).toEqual([{ code: "unbalanced_condition" }]);
    }
    expect(render("a{{else}}b{{/if}}").text).toBe("a{{else}}b{{/if}}");
    expect(render("{{#if miasto}}a{{else}}b").text).toBe("{{#if miasto}}a{{else}}b");
    expect(render("{{#if company}}a{{else}}b{{else}}c{{/if}}").text).toBe("a");
  });

  it("reports unknown condition fields and lists variables from both branches", () => {
    expect(checkTemplate("{{#if nope}}{{firstName}}{{else}}{{company|x}}{{/if}}", known)).toEqual({
      issues: [{ code: "unknown_variable", name: "nope" }],
      variables: [{ name: "firstName", fallback: undefined }, { name: "company", fallback: "x" }],
      conditions: ["nope"],
    });
  });

  it("ignores condition tags in the brace balance", () => {
    expect(checkTemplate("{a|{{#if company}}b{{/if}}}", known).issues).toEqual([]);
  });

  it("renders 10,000 characters of nested and unclosed tags quickly", () => {
    const templates = ["{{#if company}}".repeat(667), "{{#if company}}x{{else}}".repeat(400), "{{/if}}{{else}}".repeat(700), "{{#if a}}{{#if b}}y{{/if}}".repeat(400)];
    const before = process.cpuUsage();
    for (const template of templates) {
      render(template);
      checkTemplate(template, known);
    }
    expect(process.cpuUsage(before).user / 1000).toBeLessThan(100);
  });
});

describe("checkTemplate", () => {
  it("finds unknown variables and unbalanced braces", () => {
    expect(checkTemplate("{{firstName}} {{nope}} {{nope|x}}", known).issues).toEqual([{ code: "unknown_variable", name: "nope" }]);
    expect(checkTemplate("{Hi|Hello", known).issues).toEqual([{ code: "unbalanced_braces" }]);
    expect(checkTemplate("Hi} {", known).issues).toEqual([{ code: "unbalanced_braces" }]);
    expect(checkTemplate("{{firstName|Ola}} {a|{b|c}}", known)).toMatchObject({ issues: [], variables: [{ name: "firstName", fallback: "Ola" }] });
  });
});

describe("text guards", () => {
  it("keeps subjects on one line", () => {
    expect(toSubjectLine("Hi\r\nBcc: x@y.z")).toBe("Hi Bcc: x@y.z");
    expect(toSubjectLine("Hi\u2028Bcc:\u0085x\tz\u0000")).toBe("Hi Bcc: x z");
    expect(toSubjectLine("Invoice \u202egpj.exe")).toBe("Invoice gpj.exe");
  });

  it("handles hostile 10,000-character templates quickly", () => {
    const before = process.cpuUsage();
    for (const template of [`{{a|${" ".repeat(10_000)}`, "{".repeat(5_000) + "a|b" + "}".repeat(5_000), "{a|b}".repeat(2_000), `{{${"a".repeat(9_990)}`]) {
      renderTemplate(template, values, "s");
      checkTemplate(template, known);
    }
    expect(process.cpuUsage(before).user / 1000).toBeLessThan(1_000);
  });
  it("drops marker characters from templates", () => expect(toTemplateText("a\uE000b\u0000c")).toBe("abc"));
});
