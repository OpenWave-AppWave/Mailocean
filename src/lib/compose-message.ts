import { randomUUID } from "node:crypto";
import { toSubjectLine } from "@/lib/template";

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

export type ComposedMessage = {
  messageId: string;
  subject: string;
  text: string;
  headers: Record<string, string>;
  inReplyTo: string | null;
};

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
  return { messageId: `<${randomUUID()}@${input.senderDomain}>`, subject, text: `${parts.join("\n\n")}\n`, headers, inReplyTo };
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
