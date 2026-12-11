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
    const started = performance.now();
    for (const template of [`{{a|${" ".repeat(10_000)}`, "{".repeat(5_000) + "a|b" + "}".repeat(5_000), "{a|b}".repeat(2_000), `{{${"a".repeat(9_990)}`]) {
      renderTemplate(template, values, "s");
      checkTemplate(template, known);
    }
    expect(performance.now() - started).toBeLessThan(1_000);
  });
  it("drops marker characters from templates", () => expect(toTemplateText("a\uE000b\u0000c")).toBe("abc"));
});
