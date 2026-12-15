import { describe, expect, it } from "vitest";
import { scoreStep } from "./draft-score";

const good = {
  subject: "audyt {{company|sklepu}}",
  body: "{Dzień dobry|Dzień dobry Państwu},\n\n{{aiLine|Oglądałem Państwa sklep.}} Przygotowałem bezpłatną listę 10 błędów na stronie {{company|Państwa firmy}}. {Czy mogę|Mogę} ją przesłać?",
};
const codes = (hints: { code: string }[]) => hints.map((h) => h.code);

describe("scoreStep", () => {
  it("finds nothing in a short first email with a concrete free offer and one question", () => {
    expect(scoreStep(good, 0)).toEqual([]);
  });

  it("flags length, several questions, exclamation marks, capitals, links and spam words in any spintax option", () => {
    const body = `${"słowo ".repeat(95)}Czy to ma sens? A może nie? {Zobacz|KLIKNIJ TUTAJ} https://a.example i www.b.example! Tylko dziś PROMOCJA.`;
    expect(scoreStep({ subject: "", body }, 1)).toEqual([
      { code: "too_long", words: expect.any(Number) },
      { code: "questions", count: 2 },
      { code: "spam_words", words: "kliknij tutaj, tylko dziś, promocja" },
      { code: "exclamation" },
      { code: "caps", words: "KLIKNIJ, TUTAJ, PROMOCJA" },
      { code: "links", count: 2 },
    ]);
  });

  it("counts a variable's fallback as read, but never a variable's name as capitals", () => {
    expect(scoreStep({ subject: "x", body: "{{COMPANY|firma}} wysyłam darmowy audyt. Chcesz?" }, 0)).toEqual([]);
  });

  it("asks for a subject and an offer in the first email only, and allows one link in follow-ups", () => {
    const body = "Dzień dobry, piszę w sprawie współpracy. Zobacz https://example.com";
    expect(codes(scoreStep({ subject: "", body }, 0))).toEqual(["subject_empty", "links", "no_offer"]);
    expect(scoreStep({ subject: "", body }, 2)).toEqual([]);
  });

  it("reports an empty body and an overlong subject", () => {
    expect(scoreStep({ subject: "a".repeat(61), body: "  " }, 0)).toEqual([{ code: "empty_body" }, { code: "subject_long", length: 61 }]);
  });

  it("matches Polish words with their endings, but whole words only where no ending is allowed", () => {
    expect(scoreStep({ subject: "", body: "Mamy gwarancję zwrotu." }, 1)).toEqual([{ code: "spam_words", words: "gwarancję" }]);
    expect(scoreStep({ subject: "", body: "Mamy program bonusowy i cashback." }, 1)).toEqual([]);
  });
});
