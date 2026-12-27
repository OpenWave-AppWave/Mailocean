import { type AddressObject, MailParser, type ParsedMail, simpleParser } from "mailparser";
import { normaliseEmail } from "@/lib/contact-import";
import { isBounceSender } from "@/lib/reply-parse";
import { htmlToText } from "@/lib/web-fetch";

/** The converter keeps lists and links, but takes longer than linear: 2 MB of table cells held the worker for 20 seconds, 500 KB for half of one. */
const MAX_RICH_HTML = 200_000;

type Address = AddressObject["value"][number];
/**
 * Replaces the parser's own step for every header with addresses, also in the parts of a message. That one turns a domain
 * written as "xn--…" into Unicode, in time that grows with the square of its length: one address of 512 KB held the
 * worker for 37 seconds. We compare domains as they are written in DNS, so nothing needs it. An encoded word is no
 * address (RFC 2047, section 5). `mail-parse.test.ts` fails when the parser stops asking here.
 */
(MailParser.prototype as unknown as { decodeAddresses: (addresses: Address[]) => void }).decodeAddresses = function (this: { libmime: { decodeWords: (text: string) => string } }, addresses) {
  for (const one of addresses) {
    try {
      one.name = this.libmime.decodeWords((one.name ?? "").trim());
    } catch {
      // Kept as it is.
    }
    if (one.address?.includes("=?")) one.address = "";
    if (one.group) (this as unknown as MailParser & { decodeAddresses: (addresses: Address[]) => void }).decodeAddresses(one.group);
  }
};

/** A stranger's message (the parser takes 1 MB of header, for itself and for each part). Text that has only an HTML version too long to convert comes from the plain linear scan instead. */
export async function parseMail(source: Buffer): Promise<ParsedMail> {
  const parsed = await simpleParser(source, { skipHtmlToText: false, skipTextToHtml: true, skipImageLinks: true, maxHtmlLengthToParse: MAX_RICH_HTML });
  return parsed.text?.trim() || !parsed.html ? parsed : { ...parsed, text: htmlToText(parsed.html).text };
}

const LOCAL = "[\\p{L}\\p{N}_.+'&/=!#$%*?^{|}~`-]{1,64}";
const DOMAIN = "(?:[\\p{L}\\p{N}_-]{1,63}\\.){1,20}(?:xn--[a-z0-9-]{1,59}|\\p{L}{2,24})";
const WHOLE = new RegExp(`^${LOCAL}@${DOMAIN}\\.?$`, "iu");
/** The text is one address we understand from its first sign to its last. An answer goes to no other. */
export const isWholeAddress = (text: string) => WHOLE.test(text) && !text.includes("=?") && !/\p{Default_Ignorable_Code_Point}/u.test(text);
/** What may be an address, or a piece of one: only to find the contact a message may be from, never to write to. */
const MAYBE = new RegExp(`${LOCAL}@${DOMAIN}`, "giu");

const FIELD_CHARS = 2_000;
/** Marked, so that what is left of an address is none. */
const cut = (text: string, chars: number) => (text.length > chars ? `${text.slice(0, chars)}…` : text);
/** The From field as one line of text. The parser keeps the bytes of a header as they came. */
function fromField(parsed: ParsedMail) {
  const line = parsed.headerLines.find((header) => header.key === "from")?.line.slice(5) ?? "";
  const text = (/^[\u0000-\u00ff]*$/.test(line) ? Buffer.from(line, "latin1").toString("utf8") : line).replace(/[ \t\r\n]+/g, " ").trim();
  // Cut between two addresses: half of one is another one.
  if (text.length <= FIELD_CHARS) return text;
  const end = Math.max(text.lastIndexOf(" ", FIELD_CHARS), text.lastIndexOf(",", FIELD_CHARS));
  return end < 0 ? cut(text, FIELD_CHARS) : text.slice(0, end + 1);
}

/** What stands for an address here, whole or not; some programs put one in apostrophes. */
const written = (parts: string[]) => [...new Set(parts.map((part) => part.trim().replace(/^'([^']+)'$/, "$1")).filter((part) => part.length > 1 && part.includes("@")))];

/**
 * Who wrote a message. `address` decides whom an answer goes to, so it is an address that stands in the field as a whole:
 * - as the parser reads it, when the field says so too: in brackets, or in a proper list;
 * - else the only one written there. Without brackets the parser puts "Firma S.A. jan@firma.pl" together to
 *   "S.A.jan@firma.pl", which nobody wrote.
 * Where anything is left to guess (two addresses side by side, a sign we do not know in one of them), it is the text of the
 * field: a member sees it, and no answer can be sent to it (`answerAddress`). `among` holds what may be an address in it, so
 * that the message still finds its contact. All this proves nothing, as no From does. A mail system may give only its
 * name ("From: MAILER-DAEMON").
 */
export function senderOf(parsed: ParsedMail): { address: string; name: string; among: string[] } {
  const people = (parsed.from?.value ?? []).flatMap((entry) => entry.group ?? [entry]);
  const { address = "", name = "" } = people.find((person) => person.address) ?? people[0] ?? {};
  const first = normaliseEmail(address);
  if (isBounceSender(first)) return { address: first, name, among: [] };
  const field = fromField(parsed);
  // What stands in quotes or in a comment is a name; a sign stays for it, so that what it touches is not whole.
  const plain = field.replace(/"(?:[^"\\]|\\.)*"|\([^()]*\)/g, "\ufffc");
  const beside = written(plain.split(/[ ,;:<>]+/));
  const brackets = [...plain.matchAll(/<([^<>]*[^<> ][^<>]*)>/g)].flatMap((m) => m[1].split(/[,;]/));
  const said = brackets.length ? brackets.map((part) => written([part])[0] ?? part) : beside;
  // Brackets without their pair, or a dot that may go on with the domain: "jan@firma.pl .evil.com".
  const sure = !/[<>]/.test(plain.replace(/<[^<>]*>/g, "")) && (brackets.length > 0 || !/@[^ ]*(?: \.|\. )/.test(plain));
  if (sure && said.length && said.every(isWholeAddress)) {
    const read = new Set(people.flatMap((person) => normaliseEmail(person.address ?? "").replace(/^'([^']+)'$/, "$1")));
    const whole = said.map(normaliseEmail);
    const chosen = first.replace(/^'([^']+)'$/, "$1");
    if (whole.every((one) => read.has(one)) && beside.some((one) => normaliseEmail(one) === chosen)) return { address: chosen, name, among: [] };
    if (beside.length === 1 && isWholeAddress(beside[0])) return { address: normaliseEmail(beside[0]), name, among: [] };
  }
  if (!field.includes("@")) return { address: isBounceSender(name) ? name : "", name, among: [] };
  return { address: cut(field.toLowerCase(), 300), name: "", among: [...new Set((field.replace(/ ?@ ?/g, "@").match(MAYBE) ?? []).map(normaliseEmail))].slice(0, 5) };
}
