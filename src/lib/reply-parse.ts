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

export const isBounceSender = (address: string) => /^(mailer-daemon|postmaster)@/i.test(address);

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

/** The new text of a reply: cut at the first quoted-history marker, trailing whitespace removed. */
export function stripQuoted(text: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let end = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (QUOTE_HEADERS.some((re) => re.test(line))) {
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
const FREE_MAIL = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "msn.com", "yahoo.com", "icloud.com", "me.com", "aol.com",
  "proton.me", "protonmail.com", "gmx.com", "gmx.net", "gmx.de", "web.de", "mail.com", "yandex.com", "zoho.com",
  "wp.pl", "o2.pl", "onet.pl", "onet.eu", "op.pl", "interia.pl", "interia.eu", "poczta.fm", "tlen.pl", "gazeta.pl", "vp.pl", "int.pl", "spoko.pl", "buziaczek.pl",
]);
export const isFreeMailDomain = (domain: string) => FREE_MAIL.has(domain.toLowerCase());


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
    .replace(/[^\s@<>,;:()]+@[a-z0-9.-]*[a-z0-9]/gi, "[email]")
    .replace(/\bhttps?:\/\/\S+|\bwww\.\S+/gi, "[link]")
    .replace(/\+?\d[\d\s().-]{7,}\d/g, "[phone]")
    .slice(0, 4000);
}
