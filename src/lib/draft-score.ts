import { renderTemplate } from "@/lib/template";

// Pure checks of one email in a sequence, shown as hints before saving (cold outreach rules: short, one question,
// a concrete free offer first, nothing that reads like an ad or trips spam filters).

export type ScoreHint =
  | { code: "empty_body" }
  | { code: "too_long"; words: number }
  | { code: "questions"; count: number }
  | { code: "spam_words"; words: string }
  | { code: "exclamation" }
  | { code: "caps"; words: string }
  | { code: "links"; count: number }
  | { code: "no_offer" }
  | { code: "subject_empty" }
  | { code: "subject_long"; length: number };

export const MAX_WORDS = 90;
export const MAX_SUBJECT = 60;

// "*" at the end matches any ending (Polish inflection); everything else is a whole word or phrase.
const SPAM_WORDS = [
  // English
  "act now",
  "buy now",
  "order now",
  "click here",
  "limited time",
  "last chance",
  "special offer",
  "special promotion",
  "best price",
  "lowest price",
  "risk-free",
  "risk free",
  "no obligation",
  "100% free",
  "guarantee*",
  "urgent",
  "winner",
  "congratulations",
  "cash",
  "earn money",
  "make money",
  "extra income",
  "cheap",
  "discount*",
  "bonus",
  "once in a lifetime",
  "don't miss",
  "exclusive deal",
  // Polish
  "kliknij tutaj",
  "kliknij w link",
  "kup teraz",
  "zamów teraz",
  "tylko dziś",
  "tylko dzisiaj",
  "ostatnia szansa",
  "oferta specjalna",
  "specjalna oferta",
  "promocj*",
  "okazj*",
  "najniższa cena",
  "gwarancj*",
  "gwarantuj*",
  "bez ryzyka",
  "bez zobowiązań",
  "pilne",
  "pilna",
  "wygrał*",
  "wygran*",
  "gratulacje",
  "zarabiaj*",
  "dodatkowy dochód",
  "100% za darmo",
  "rabat*",
  "tanio",
  "taniej",
  "nie przegap*",
  "ekskluzywn*",
];
// Signs of a concrete free offer in the first email (prefixes).
const OFFER_WORDS = [
  "free",
  "no cost",
  "complimentary",
  "audit",
  "analysis",
  "review",
  "sample",
  "checklist",
  "plan",
  "report",
  "guide",
  "template",
  "send you",
  "i'll send",
  "prepare",
  "darmow",
  "za darmo",
  "bezpłatn",
  "gratis",
  "audyt",
  "analiz",
  "przegląd",
  "próbk",
  "list",
  "raport",
  "poradnik",
  "szablon",
  "wyślę",
  "prześlę",
  "podeślę",
  "przygotuj",
];

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const NOT_WORD = "[\\p{L}\\p{N}]";
const SPAM = SPAM_WORDS.map((w) => new RegExp(`(?<!${NOT_WORD})${escape(w.replace("*", ""))}${w.endsWith("*") ? "\\p{L}*" : `(?!${NOT_WORD})`}`, "iu"));
const OFFER = new RegExp(`(?<!${NOT_WORD})(?:${OFFER_WORDS.map(escape).join("|")})`, "iu");
const LINK = /https?:\/\/|www\./gi;

/** Hints for one variant of step `index` (0 = the first email). An empty list means nothing to fix. */
export function scoreStep(variant: { subject: string; body: string }, index: number): ScoreHint[] {
  const hints: ScoreHint[] = [];
  const subject = renderTemplate(variant.subject, new Map(), "score").text.trim();
  if (index === 0 && !subject) hints.push({ code: "subject_empty" });
  if (subject.length > MAX_SUBJECT) hints.push({ code: "subject_long", length: subject.length });
  if (!variant.body.trim()) return [{ code: "empty_body" }, ...hints];

  // Length and questions as one recipient reads it (fallbacks in, one spintax option); words, capitals and links
  // in every spintax option, without the variable tags.
  const read = renderTemplate(variant.body, new Map(), "score").text;
  const raw = variant.body.replace(/\{\{[^{}]*\}\}/g, " ");
  const words = read.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
  if (words > MAX_WORDS) hints.push({ code: "too_long", words });
  const questions = read.split("?").length - 1;
  if (questions > 1) hints.push({ code: "questions", count: questions });
  const spam = [...new Set(SPAM.flatMap((re) => raw.match(re)?.[0].toLowerCase() ?? []))];
  if (spam.length) hints.push({ code: "spam_words", words: spam.join(", ") });
  if (raw.includes("!")) hints.push({ code: "exclamation" });
  const caps = [...new Set(raw.match(/\p{L}{4,}/gu)?.filter((w) => w === w.toUpperCase() && w !== w.toLowerCase()))];
  if (caps.length) hints.push({ code: "caps", words: caps.slice(0, 5).join(", ") });
  const links = raw.match(LINK)?.length ?? 0;
  // Links in a first cold email hurt deliverability; later ones carry at most the product link.
  if (links > (index === 0 ? 0 : 1)) hints.push({ code: "links", count: links });
  if (index === 0 && !OFFER.test(raw)) hints.push({ code: "no_offer" });
  return hints;
}
