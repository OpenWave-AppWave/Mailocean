// Pure helpers for incoming mail: what kind of message it is and which part is the new text.

// Only at the start, so a reply ("Re: …") to a campaign subject that mentions holidays is not taken for one.
const AUTO_SUBJECT = /^\s*(out of (the )?office|automatic reply|auto(matic)?[- ]?reply|autoreply|autoresponder|abwesenheit|nieobecno|odpowied[zź] automatyczna|automatyczna odpowied|autoodpowied)/i;

/** RFC 3834 and the common vendor headers, plus subject patterns for servers that send neither. */
export function isAutoReply(headers: { autoSubmitted?: string; autoReply?: boolean; precedence?: string }, subject: string) {
  if (headers.autoSubmitted && headers.autoSubmitted.trim().toLowerCase() !== "no") return true;
  if (headers.autoReply) return true;
  if (headers.precedence && /auto_reply/i.test(headers.precedence)) return true;
  return AUTO_SUBJECT.test(subject);
}

/** Mail systems also write themselves without a domain. */
export const isBounceSender = (address: string) => /^(mailer-daemon|postmaster)(@|$)/i.test(address);

// Whole month names and abbreviations in English, Polish (both cases) and German; prefixes would read "list" as November.
const MONTHS = [
  "january jan styczeń stycznia sty januar",
  "february feb luty lutego lut februar",
  "march mar marzec marca märz",
  "april apr kwiecień kwietnia kwi",
  "may maj maja mai",
  "june jun czerwiec czerwca cze juni",
  "july jul lipiec lipca lip juli",
  "august aug sierpień sierpnia sie",
  "september sep sept wrzesień września wrz",
  "october oct październik października paź oktober okt",
  "november nov listopad listopada lis",
  "december dec grudzień grudnia gru dezember dez",
].map((forms) => new Set(forms.split(" ")));
const month = (word: string) => {
  const index = MONTHS.findIndex((forms) => forms.has(word.toLowerCase()));
  return index < 0 ? undefined : index + 1;
};
const MONTH_WORD = "([A-Za-zÄäÖöÜüĄąĆćĘęŁłŃńÓóŚśŹźŻż]{3,12})";
const DATE_PATTERNS: [RegExp, (m: RegExpMatchArray) => [number, number, number | undefined] | null][] = [
  [/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/g, (m) => [Number(m[3]), Number(m[2]), Number(m[1])]],
  // Day first (Europe); a first number above 12 can only be a day, a second one above 12 means US order.
  [/\b(\d{1,2})[./-](\d{1,2})(?:[./-](\d{2,4}))?\b/g, (m) => (Number(m[2]) > 12 ? [Number(m[2]), Number(m[1]), year(m[3])] : [Number(m[1]), Number(m[2]), year(m[3])])],
  [new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\.?\\s+(?:of\\s+)?${MONTH_WORD}\\.?(?:,?\\s+(\\d{4}))?`, "g"), (m) => (month(m[2]) ? [Number(m[1]), month(m[2]) as number, year(m[3])] : null)],
  [new RegExp(`\\b${MONTH_WORD}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?`, "g"), (m) => (month(m[1]) ? [Number(m[2]), month(m[1]) as number, year(m[3])] : null)],
];
function year(text: string | undefined) {
  if (!text) return undefined;
  const value = Number(text);
  return text.length === 2 ? 2000 + value : value;
}
const DAY_MS = 86_400_000;
/** More than anybody writes above a quote; a stranger's mail can be megabytes. */
const MAX_NEW_TEXT = 20_000;

/**
 * When an out-of-office reply says its sender is back: the business day after the latest date in its new text that
 * lies within 120 days of arrival, capped at 30 days after arrival. Null without such a date. Dates are UTC midnights.
 */
export function returnDate(text: string, receivedAt: Date): Date | null {
  const body = stripQuoted(text.slice(0, MAX_NEW_TEXT)).slice(0, 4000);
  const today = Date.UTC(receivedAt.getUTCFullYear(), receivedAt.getUTCMonth(), receivedAt.getUTCDate());
  let latest: number | null = null;
  for (const [pattern, read] of DATE_PATTERNS) {
    for (const match of body.matchAll(pattern)) {
      const parts = read(match);
      if (!parts) continue;
      const [day, monthNumber, explicitYear] = parts;
      if (monthNumber < 1 || monthNumber > 12 || day < 1 || day > 31) continue;
      let at = Date.UTC(explicitYear ?? receivedAt.getUTCFullYear(), monthNumber - 1, day);
      // A date without a year that already passed means next year (back on 5 January, written in December).
      if (explicitYear === undefined && at < today - DAY_MS) at = Date.UTC(receivedAt.getUTCFullYear() + 1, monthNumber - 1, day);
      if (new Date(at).getUTCDate() !== day || at < today || at > today + 120 * DAY_MS) continue;
      if (latest === null || at > latest) latest = at;
    }
  }
  if (latest === null) return null;
  let resume = latest + DAY_MS;
  while ([0, 6].includes(new Date(resume).getUTCDay())) resume += DAY_MS;
  return new Date(Math.min(resume, today + 30 * DAY_MS));
}

/** Permanent (5.x.x), temporary (4.x.x) or unknown delivery status in a bounce report. */
export function bounceStatus(raw: string): "permanent" | "temporary" | "unknown" {
  const status = raw.match(/^Status:\s*([245])\.\d{1,3}\.\d{1,3}/im)?.[1];
  if (status === "5") return "permanent";
  if (status === "4") return "temporary";
  return /\b5\d\d[ -]5\.\d\.\d/.test(raw) ? "permanent" : "unknown";
}

/** Every <…@…> Message-ID in a text (headers of an attached original, References, …). */
export function messageIds(text: string): string[] {
  // No control characters: decoded headers could otherwise smuggle a NUL into a query.
  return [...new Set(text.match(/<[^<>\s@\u0000-\u001f]{1,200}@[^<>\s\u0000-\u001f]{1,200}>/g) ?? [])].slice(0, 100);
}

const QUOTE_HEADERS = [
  /^\s*On .{1,200}wrote:\s*$/i,
  /^\s*W dniu .{1,200}(pisze|napisał\(a\)|napisał|napisała):\s*$/i,
  /^\s*Dnia .{1,200}(pisze|napisał\(a\)|napisał|napisała):\s*$/i,
  /^\s*-{2,}\s*(Original Message|Oryginalna wiadomość|Wiadomość oryginalna|Forwarded message)\s*-{2,}\s*$/i,
  /^\s*(From|Od):\s.+$/i,
  /^\s*_{10,}\s*$/,
];
/**
 * "wt., 3 cze 2025 o 10:12 Jan <jan@x.pl> napisał(a):", "Am 3.6.2025 um 10:12 schrieb Jan:", also broken into two lines by
 * the sender's program. People write like that themselves ("at 10:30 my boss wrote:"), so a quote has to follow or an
 * address to stand there.
 */
const WROTE = /\b(?:wrote|schrieb|napisał\(a\)|napisała?)(?: .{1,100})?:\s*$/i;
function quotes(lines: string[], i: number) {
  for (const last of [i, i + 1]) {
    const header = lines.slice(i, last + 1).join(" ");
    if (header.length > 400 || !/\d{1,2}[:.]\d{2}/.test(lines[i]) || !WROTE.test(lines[last] ?? "")) continue;
    // A header of its own, under a line somebody wrote.
    if (last > i && /\d{1,2}[:.]\d{2}/.test(lines[last])) continue;
    if (/<[^<>\s]{1,200}@[^<>\s]{1,200}>/.test(header) || lines.slice(last + 1, last + 4).find((line) => line.trim())?.startsWith(">")) return true;
  }
  return false;
}

/** The new text of a reply: cut at the first quoted-history marker, trailing whitespace removed. */
export function stripQuoted(text: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let end = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (QUOTE_HEADERS.some((re) => re.test(line)) || quotes(lines, i)) {
      end = i;
      break;
    }
    // Two quoted lines in a row: the quote starts here.
    if (line.startsWith(">") && lines[i + 1]?.startsWith(">")) {
      end = i;
      break;
    }
  }
  return lines.slice(0, end).join("\n").trim();
}

// Free mail providers: one address there says nothing about a company.
export const FREE_MAIL_DOMAINS = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "msn.com", "yahoo.com", "icloud.com", "me.com", "aol.com",
  "proton.me", "protonmail.com", "gmx.com", "gmx.net", "gmx.de", "web.de", "mail.com", "yandex.com", "zoho.com",
  "wp.pl", "o2.pl", "onet.pl", "onet.eu", "op.pl", "interia.pl", "interia.eu", "poczta.fm", "tlen.pl", "gazeta.pl", "vp.pl", "int.pl", "spoko.pl", "buziaczek.pl",
]);
export const isFreeMailDomain = (domain: string) => FREE_MAIL_DOMAINS.has(domain.toLowerCase());


/**
 * What an AI request may see of a reply: the new text only (quotes cut), without addresses, links or
 * phone numbers. Empty when nothing new is left, never the raw body.
 */
export function textForAi(body: string) {
  return stripQuoted(body)
    .split("\n")
    .filter((line) => !line.trimStart().startsWith(">"))
    .join("\n")
    .trim()
    // Bounded: from each letter of a long word without an @ it would otherwise read to the end.
    .replace(/[^\s@<>,;:()]{1,320}@[a-z0-9.-]*[a-z0-9]/gi, "[email]")
    .replace(/\bhttps?:\/\/\S+|\bwww\.\S+/gi, "[link]")
    .replace(/\+?\d[\d\s().-]{7,}\d/g, "[phone]")
    .slice(0, 4000);
}
