import { type ParsedMail, simpleParser } from "mailparser";
import { isBounceSender } from "@/lib/reply-parse";
import { htmlToText } from "@/lib/web-fetch";

/** The converter keeps lists and links, but above this 2 MB of table cells held the worker for 20 seconds. */
const MAX_RICH_HTML = 500_000;

/** A stranger's message. Text that has only an HTML version too long to convert comes from the plain linear scan instead. */
export async function parseMail(source: Buffer): Promise<ParsedMail> {
  const parsed = await simpleParser(source, { skipHtmlToText: false, skipTextToHtml: true, skipImageLinks: true, maxHtmlLengthToParse: MAX_RICH_HTML });
  return parsed.text?.trim() || !parsed.html ? parsed : { ...parsed, text: htmlToText(parsed.html).text };
}

/** The first address in From, also one inside a group. A mail system may give only its name ("From: MAILER-DAEMON"). */
export function senderOf(parsed: ParsedMail) {
  const people = (parsed.from?.value ?? []).flatMap((entry) => entry.group ?? [entry]);
  const { address = "", name = "" } = people.find((person) => person.address) ?? people[0] ?? {};
  return { address: address || (isBounceSender(name) ? name : ""), name };
}
