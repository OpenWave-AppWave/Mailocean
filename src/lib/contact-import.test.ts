import { describe, expect, it } from "vitest";
import { type ImportRow, csvCell, importRow, decodeCsv, guessField, isValidEmail, mergeRows, normaliseEmail, normaliseKey, parseSuppressionLine, toCsv } from "./contact-import";

describe("guessField", () => {
  it.each([
    ["E-mail", { kind: "standard", field: "email" }],
    ["Adres e-mail", { kind: "standard", field: "email" }],
    ["Imię", { kind: "standard", field: "firstName" }],
    ["Nazwisko", { kind: "standard", field: "lastName" }],
    ["Last Name", { kind: "standard", field: "lastName" }],
    ["Firma", { kind: "standard", field: "company" }],
    ["Job title", { kind: "standard", field: "title" }],
    ["Strona WWW", { kind: "standard", field: "website" }],
    ["Nr telefonu", { kind: "standard", field: "phone" }],
    ["Miasto / Województwo", { kind: "custom", key: "miasto_wojewodztwo" }],
    ["Miasto", { kind: "custom", key: "city" }],
    ["Branża", { kind: "custom", key: "industry" }],
    ["LinkedIn URL", { kind: "custom", key: "linkedin" }],
    ["Właściciel", { kind: "custom", key: "wlasciciel" }],
    ["  ", null],
  ])("%s", (header, expected) => expect(guessField(header)).toEqual(expected));

  it("caps keys at 40 characters", () => expect(normaliseKey("x".repeat(60))).toHaveLength(40));
});

describe("decodeCsv", () => {
  it("reads UTF-8 with a BOM", () => {
    expect(decodeCsv(new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode("Imię;Łódź")]))).toBe("Imię;Łódź");
  });
  it("falls back to Windows-1250", () => {
    expect(decodeCsv(new Uint8Array([0x49, 0x6d, 0x69, 0xea, 0x3b, 0xa3, 0xf3, 0x64, 0x9f]))).toBe("Imię;Łódź");
  });
});

describe("mergeRows", () => {
  it("keeps the first non-empty value per field and custom key", () => {
    const rows: ImportRow[] = [
      { line: 2, email: "a@x.pl", firstName: undefined, company: "A", custom: { city: "Kraków" } },
      { line: 3, email: "a@x.pl", firstName: "Ola", company: "B", custom: { city: "Gdańsk", size: "10" } },
      { line: 4, email: "b@x.pl" },
    ];
    const merged = mergeRows(rows);
    expect(merged).toEqual([
      { line: 2, email: "a@x.pl", firstName: "Ola", company: "A", custom: { city: "Kraków", size: "10" } },
      { line: 4, email: "b@x.pl" },
    ]);
  });
});

describe("parseSuppressionLine", () => {
  it.each([
    ["Jan@Firma.PL", { kind: "email", value: "jan@firma.pl" }],
    ["@konkurencja.pl", { kind: "domain", value: "konkurencja.pl" }],
    ["konkurencja.com.pl", { kind: "domain", value: "konkurencja.com.pl" }],
    ["not an entry", null],
    ["", null],
    ["@", null],
  ])("%s", (line, expected) => expect(parseSuppressionLine(line)).toEqual(expected));
});

describe("addresses and domains in one form", () => {
  it("writes a domain as DNS does, and leaves what is no domain to be refused", () => {
    for (const written of ["Jan@żółw.pl", " jan@ŻÓŁW.PL ", "jan@xn--w-uga1v8h.pl", "jan@XN--W-UGA1V8H.pl", "jan@z\u0307o\u0301łw.pl"]) expect(normaliseEmail(written), written).toBe("jan@xn--w-uga1v8h.pl");
    expect(normaliseEmail("Jan@Firma.pl")).toBe("jan@firma.pl");
    for (const written of ["jan", "jan@", "jan@żółw.pl/x", "jan@żółw.pl:25", "jan@ż ółw.pl", `jan@${"ż".repeat(300)}.pl`]) expect(isValidEmail(normaliseEmail(written)), written).toBe(false);
  });
  it("blocklist lines too", () => {
    expect(parseSuppressionLine("jan@żółw.pl")).toEqual({ kind: "email", value: "jan@xn--w-uga1v8h.pl" });
    for (const written of ["@żółw.pl", "Żółw.pl", "xn--w-uga1v8h.pl"]) expect(parseSuppressionLine(written)).toEqual({ kind: "domain", value: "xn--w-uga1v8h.pl" });
  });
});

describe("csv export", () => {
  it("neutralises formulas and quotes cells", () => {
    expect(csvCell('=HYPERLINK("http://x")')).toBe(`"'=HYPERLINK(""http://x"")"`);
    expect(csvCell("+48 123")).toBe(`"'+48 123"`);
    expect(csvCell("@SUM(A1)")).toBe(`"'@SUM(A1)"`);
    expect(csvCell("Zażółć; gęślą")).toBe(`"Zażółć; gęślą"`);
    expect(csvCell(null)).toBe(`""`);
  });
  // LibreOffice and Excel split on the separator of their language: each part is a cell there, and ran as a formula.
  it.each([["Jan;=1+1;x", "Jan;'=1+1;x"], ["Jan,=1+1", "Jan,'=1+1"], ["a\n=2+2", "a\n'=2+2"], ["a\t@SUM(A1)", "a\t'@SUM(A1)"], ['a; "=1+1"', `a; ""'=1+1""`], ["a\r\n+1", "a\r\n'+1"], ["a - b; c=d", "a - b; c=d"], ["\tcmd", "'\tcmd"]])("neutralises a formula inside a cell %j", (value, safe) => {
    expect(csvCell(value)).toBe(`"${safe}"`);
  });
  it("starts with a BOM and separates with semicolons", () => {
    expect(toCsv([["a", "b"]])).toBe('\uFEFF"a";"b"\r\n');
  });
});

describe("importRow", () => {
  it("accepts keys normaliseKey produces and rejects prototype keys", () => {
    expect(importRow.safeParse({ line: 2, email: "a@x.pl", custom: { miasto_region: "Łódź" } }).success).toBe(true);
    expect(importRow.safeParse({ line: 2, email: "a@x.pl", custom: { _hidden: "x" } }).success).toBe(false);
    const parsed = importRow.parse(JSON.parse('{"line":2,"email":"a@x.pl","custom":{"__proto__":{"polluted":true},"ok":"y"}}'));
    expect(parsed.custom).toEqual({ ok: "y" });
    expect(Object.getPrototypeOf(parsed.custom)).toBe(Object.prototype);
  });

  it("repairs a lone surrogate left by cutting an emoji in half", () => {
    expect(importRow.parse({ line: 2, email: "a@x.pl", custom: { note: "ok \ud83d" } }).custom).toEqual({ note: "ok \ufffd" });
  });

  it("drops NUL characters Postgres would reject", () => {
    expect(importRow.parse({ line: 2, email: "a@x.pl\u0000", firstName: "Ol\u0000a", custom: { city: "\u0000Łódź" } })).toMatchObject({
      email: "a@x.pl",
      firstName: "Ola",
      custom: { city: "Łódź" },
    });
  });
});
