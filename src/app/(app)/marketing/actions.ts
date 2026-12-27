"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { MAIL_STREAMS, type MailStream } from "@/db/schema";
import { toStorable } from "@/lib/contact-import";
import { withoutQueryValues } from "@/lib/db";
import { BRAND_FONTS, domainsIn } from "@/lib/mailing/brand-look";
import { checkSender, deleteBrand, deleteReturns, deleteSender, saveBrand, saveReturns, saveSender } from "@/lib/mailing/brands";
import { resumeSender } from "@/lib/mailing/guard";
import { LINK_IN_TEXT } from "@/lib/mailing/queue";
import { HOSTNAME } from "@/lib/net-guard";
import { withOwnPassword } from "@/lib/own-password";
import { allow } from "@/lib/rate-limit";
import { requireMember } from "@/lib/session";
import { stillSignedIn } from "@/lib/team";

const refresh = () => revalidatePath("/marketing", "layout");
const id = z.uuid();
const stream = z.enum(MAIL_STREAMS);

/** One line for a header or a label: no control characters. */
const line = (max: number) => z.string().transform(toStorable).pipe(z.string().trim().min(1).max(max).regex(/^[^\p{Cc}]+$/u));
const optional = (schema: z.ZodType<string, string>) => z.union([z.literal("").transform(() => null), schema]);
// "https://bank.example@other.example" leads to the other one.
const httpsUrl = z.url({ protocol: /^https$/, hostname: z.regexes.domain }).max(500).refine((url) => !new URL(url).username && !new URL(url).password);
const colour = z.string().trim().toLowerCase().regex(/^#[0-9a-f]{6}$/);

const brandInput = z.object({
  name: line(80).refine((s) => !LINK_IN_TEXT.test(s)),
  website: optional(httpsUrl),
  logoId: optional(z.uuid()),
  look: z.object({
    background: colour,
    surface: colour,
    text: colour,
    accent: colour,
    buttonText: colour,
    font: z.enum(Object.keys(BRAND_FONTS) as [keyof typeof BRAND_FONTS]),
    radius: z.coerce.number().int().min(0).max(24),
  }),
  locale: z.enum(["pl", "en"]),
  company: optional(line(200)),
  address: optional(z.string().transform(toStorable).pipe(z.string().trim().max(300))),
  privacyUrl: optional(httpsUrl),
  /** One host per line, as people paste them. */
  linkDomains: z
    .string()
    .max(3000)
    .transform(domainsIn)
    // A name with a top-level domain, so no IP address.
    .pipe(z.array(z.string().max(253).regex(HOSTNAME).regex(/\.[a-z][a-z0-9-]*$/)).max(10)),
});
export type BrandFormInput = z.input<typeof brandInput>;

export async function saveBrandAction(brandId: string | null, input: BrandFormInput, ownPassword = "") {
  const { user, session } = await requireMember();
  const target = z.uuid().nullable().safeParse(brandId);
  if (!target.success) return { ok: false, error: "not_found" } as const;
  const parsed = brandInput.safeParse(input);
  // The last name on the way: a wrong line of a list ends in its number.
  if (!parsed.success) return { ok: false, error: "brand_invalid", field: String(parsed.error.issues[0]?.path.findLast((part) => typeof part === "string") ?? "") } as const;
  const result = ownPassword
    ? await withOwnPassword(ownPassword, (by, allowed) => saveBrand(by.id, target.data, parsed.data, allowed, true))
    : await withoutQueryValues(saveBrand(user.id, target.data, parsed.data, (tx) => stillSignedIn(tx, user.id, session.id)));
  refresh();
  return result;
}

export async function deleteBrandAction(brandId: string) {
  const { user, session } = await requireMember();
  const target = id.safeParse(brandId);
  if (!target.success) return { ok: false, error: "not_found" } as const;
  const result = await withoutQueryValues(deleteBrand(user.id, target.data, (tx) => stillSignedIn(tx, user.id, session.id)));
  refresh();
  return result;
}

const senderInput = z.object({
  fromName: line(100),
  fromEmail: z.string().trim().pipe(z.email().max(254)),
  replyTo: optional(z.string().trim().pipe(z.email().max(254))),
  host: z.string().trim().toLowerCase().max(253).regex(HOSTNAME),
  port: z.coerce.number().int().min(1).max(65535),
  username: line(254),
  password: z.string().max(500).regex(/^[^\p{Cc}]*$/u),
  perMinute: z.coerce.number().int().min(1).max(600),
  dailyLimit: z.coerce.number().int().min(1).max(100_000),
});
export type SenderFormInput = z.input<typeof senderInput>;

// Shared with mailboxes: the app must not become a scanner or a way to guess passwords.
const mayTest = (memberId: string) => allow(`mail-test:${memberId}`, 10, 60_000);

/** Logs in to the server before saving: up to 20 s, called through `runLong`. */
export async function saveSenderAction(brandId: string, kind: MailStream, input: SenderFormInput, ownPassword = "") {
  const { user, session } = await requireMember();
  const target = z.tuple([id, stream]).safeParse([brandId, kind]);
  if (!target.success) return { ok: false, error: "not_found" } as const;
  const parsed = senderInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "sender_invalid", field: String(parsed.error.issues[0]?.path[0] ?? "") } as const;
  if (!mayTest(user.id)) return { ok: false, error: "rate_limited" } as const;
  if (parsed.data.password && !allow(`mailbox-login-hour:${user.id}`, 250, 3_600_000)) return { ok: false, error: "rate_limited" } as const;
  const { host, port, password, ...rest } = parsed.data;
  const values = { ...rest, smtp: { host, port }, password: password || null };
  const result = ownPassword
    ? await withOwnPassword(ownPassword, (by, allowed) => saveSender(by, ...target.data, values, undefined, allowed))
    : await withoutQueryValues(saveSender({ id: user.id, sessionId: session.id }, ...target.data, values));
  refresh();
  return result;
}

const returnsInput = senderInput.pick({ host: true, port: true, username: true, password: true }).extend({ returnEmail: optional(z.string().trim().pipe(z.email().max(254))) });
export type ReturnsFormInput = z.input<typeof returnsInput>;

/** Logs in to the mailbox before saving: up to 20 s, called through `runLong`. */
export async function saveReturnsAction(brandId: string, kind: MailStream, input: ReturnsFormInput, ownPassword: string) {
  const { user } = await requireMember();
  const target = z.tuple([id, stream]).safeParse([brandId, kind]);
  if (!target.success) return { ok: false, error: "not_found" } as const;
  const parsed = returnsInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "sender_invalid", field: String(parsed.error.issues[0]?.path[0] ?? "") } as const;
  if (!mayTest(user.id)) return { ok: false, error: "rate_limited" } as const;
  if (parsed.data.password && !allow(`mailbox-login-hour:${user.id}`, 250, 3_600_000)) return { ok: false, error: "rate_limited" } as const;
  const { host, port, password, username, returnEmail } = parsed.data;
  const result = await withOwnPassword(ownPassword, (by, allowed) => saveReturns(by.id, ...target.data, { returnEmail, imap: { host, port }, username, password: password || null }, allowed));
  refresh();
  return result;
}

export async function deleteReturnsAction(brandId: string, kind: MailStream) {
  const { user, session } = await requireMember();
  const target = z.tuple([id, stream]).safeParse([brandId, kind]);
  if (!target.success) return { ok: false, error: "not_found" } as const;
  const result = await withoutQueryValues(deleteReturns(user.id, ...target.data, (tx) => stillSignedIn(tx, user.id, session.id)));
  refresh();
  return result;
}

/** After the guard stopped it and a member looked into it. */
export async function resumeSenderAction(brandId: string, kind: MailStream, seen: Date) {
  const { user, session } = await requireMember();
  const target = z.tuple([id, stream, z.date()]).safeParse([brandId, kind, seen]);
  if (!target.success) return { ok: false, error: "not_found" } as const;
  const result = await withoutQueryValues(resumeSender(user.id, ...target.data, (tx) => stillSignedIn(tx, user.id, session.id)));
  refresh();
  return result;
}

/** "Test now": up to 20 s, called through `runLong`. */
export async function testSenderAction(brandId: string, kind: MailStream) {
  const { user } = await requireMember();
  const target = z.tuple([id, stream]).safeParse([brandId, kind]);
  if (!target.success) return { ok: false, error: "not_found" } as const;
  if (!mayTest(user.id)) return { ok: false, error: "rate_limited" } as const;
  const result = await withoutQueryValues(checkSender(...target.data));
  refresh();
  return result;
}

export async function deleteSenderAction(brandId: string, kind: MailStream) {
  const { user, session } = await requireMember();
  const target = z.tuple([id, stream]).safeParse([brandId, kind]);
  if (!target.success) return { ok: false, error: "not_found" } as const;
  const result = await withoutQueryValues(deleteSender(user.id, ...target.data, (tx) => stillSignedIn(tx, user.id, session.id)));
  refresh();
  return result;
}
