import { randomUUID } from "node:crypto";
import { displaySize } from "@/lib/media-file";
import { toSubjectLine } from "@/lib/template";
import { trimEnd } from "@/lib/trim-end";

export const DEFAULT_UNSUBSCRIBE_TEXT = {
  pl: "Jeśli nie chcesz otrzymywać ode mnie kolejnych wiadomości, kliknij:",
  en: "If you would rather not hear from me again, click:",
} as const;

/** Display names go into the From/To headers: no control, line-separator or bidi characters. */
export const toDisplayName = (name: string) =>
  name
    .replace(/[\u0000-\u001f\u007f\u0085\u2028\u2029\u202a-\u202e\u2066-\u2069"<>]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim()
    .slice(0, 100);

export type MailAttachment = { filename: string; contentType: string; content: Buffer; cid?: string };

export type ComposedMessage = {
  messageId: string;
  subject: string;
  text: string;
  // Only with a meme: otherwise messages stay plain text.
  html?: string;
  attachments?: MailAttachment[];
  headers: Record<string, string>;
  inReplyTo: string | null;
};

/** A meme from the library, sent inline (CID) under the message text. */
export type MessageImage = { name: string; alt: string; contentType: string; data: Buffer; width: number | null; height: number | null };

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** Escaped text with clickable links (trailing punctuation stays outside) and line breaks. */
function textToHtml(text: string) {
  return text
    .split(/(https?:\/\/[^\s<>"']+)/)
    .map((part, i) => {
      if (i % 2 === 0) return escapeHtml(part);
      const link = trimEnd(part, ".,;:!?)]");
      return `<a href="${escapeHtml(link)}">${escapeHtml(link)}</a>${escapeHtml(part.slice(link.length))}`;
    })
    .join("")
    .replace(/\r?\n/g, "<br>\n");
}

/**
 * The body from its blocks (text, signature, footer), joined by blank lines. With an image, it goes after the
 * first block as an inline attachment, the text part shows its alt text, and an HTML part is added.
 */
export function mailBody(blocks: string[], image: MessageImage | null) {
  if (!image) return { text: `${blocks.join("\n\n")}\n` };
  const cid = `${randomUUID()}@mailocean`;
  const alt = image.alt.replace(/[\r\n]+/g, " ").trim();
  const size = displaySize(image.width, image.height);
  const img = `<img src="cid:${cid}" alt="${escapeHtml(alt)}"${size ? ` width="${size.width}" height="${size.height}"` : ""} style="max-width:100%;height:auto">`;
  const [first, ...rest] = blocks;
  return {
    text: `${[first, `[${alt}]`, ...rest].join("\n\n")}\n`,
    html: `<!doctype html><html><body><div dir="auto">${[textToHtml(first), img, ...rest.map(textToHtml)].join("<br><br>\n")}</div></body></html>\n`,
    attachments: [{ filename: image.name, contentType: image.contentType, content: image.data, cid }] as MailAttachment[],
  };
}

/**
 * Builds one campaign message. Follow-ups without their own subject reply in the first message's thread.
 * The body gets the mailbox signature and the unsubscribe footer; the one-click headers point at `oneClickUrl`.
 */
export function composeMessage(input: {
  senderDomain: string;
  subject: string;
  body: string;
  signature: string | null;
  unsubscribeText: string;
  unsubscribeUrl: string;
  oneClickUrl: string;
  thread: { messageId: string; subject: string } | null;
  image?: MessageImage | null;
}): ComposedMessage {
  const ownSubject = toSubjectLine(input.subject);
  const replying = input.thread !== null && !ownSubject;
  const subject = replying ? `Re: ${input.thread?.subject ?? ""}` : ownSubject;
  const parts = [input.body.trimEnd()];
  if (input.signature?.trim()) parts.push(input.signature.trim());
  parts.push(`${input.unsubscribeText.trim()}\n${input.unsubscribeUrl}`);
  const headers: Record<string, string> = {
    "List-Unsubscribe": `<${input.oneClickUrl}>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  };
  const inReplyTo = input.thread?.messageId ?? null;
  if (inReplyTo) {
    headers["In-Reply-To"] = inReplyTo;
    headers.References = inReplyTo;
  }
  return { messageId: `<${randomUUID()}@${input.senderDomain}>`, subject, ...mailBody(parts, input.image ?? null), headers, inReplyTo };
}

/** Adds `days` calendar days, or weekdays when `businessDays`, judged in the campaign's time zone. */
export function addDelay(from: Date, days: number, businessDays: boolean, timeZone: string): Date {
  const day = 24 * 60 * 60 * 1000;
  if (!businessDays) return new Date(from.getTime() + days * day);
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short" });
  let at = from.getTime();
  let left = days;
  while (left > 0) {
    at += day;
    if (!["Sat", "Sun"].includes(weekday.format(at))) left--;
  }
  return new Date(at);
}
