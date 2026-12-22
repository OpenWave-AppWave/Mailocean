import { type AddressObject, MailParser, type ParsedMail, simpleParser } from "mailparser";
import { normaliseEmail } from "@/lib/contact-import";
import { isBounceSender } from "@/lib/reply-parse";
import { htmlToText } from "@/lib/web-fetch";

/** The converter keeps lists and links, but above this 2 MB of table cells held the worker for 20 seconds. */
const MAX_RICH_HTML = 500_000;

/** Of the header of a message, and of each part of it. */
const MAX_HEADER = 256 * 1024;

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

/** A stranger's message. Text that has only an HTML version too long to convert comes from the plain linear scan instead. */
export async function parseMail(source: Buffer): Promise<ParsedMail> {
  const parsed = await simpleParser(source, { skipHtmlToText: false, skipTextToHtml: true, skipImageLinks: true, maxHtmlLengthToParse: MAX_RICH_HTML, maxHeadSize: MAX_HEADER });
  return parsed.text?.trim() || !parsed.html ? parsed : { ...parsed, text: htmlToText(parsed.html).text };
}

/** The first address in From, also one inside a group. A mail system may give only its name ("From: MAILER-DAEMON"). */
export function senderOf(parsed: ParsedMail) {
  const people = (parsed.from?.value ?? []).flatMap((entry) => entry.group ?? [entry]);
  const { address = "", name = "" } = people.find((person) => person.address) ?? people[0] ?? {};
  return { address: normaliseEmail(address) || (isBounceSender(name) ? name : ""), name };
}
