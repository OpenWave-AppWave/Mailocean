"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { z } from "zod";
import { toStorable } from "@/lib/contact-import";
import { withoutQueryValues } from "@/lib/db";
import { MAX_DOC_BYTES } from "@/lib/mailing/content";
import { createNewsletter, deleteNewsletter, getNewsletter, pauseNewsletter, resumeBrand, resumeNewsletter, saveNewsletter, startNewsletter, stopBrand, stopNewsletter } from "@/lib/mailing/newsletters";
import { DAY_ZONE } from "@/lib/mailing/queue";
import { sendDueMail } from "@/lib/mailing/send";
import { knownVariables, makeContent, renderBrand } from "@/lib/mailing/templates";
import { sendTestMessage } from "@/lib/mailing/test-message";
import { withOwnPassword } from "@/lib/own-password";
import { allow } from "@/lib/rate-limit";
import { requireMember } from "@/lib/session";
import { type Allowed, type Result, stillSignedIn } from "@/lib/team";
import { atLocal } from "@/lib/time";

const refresh = () => revalidatePath("/marketing", "layout");
const id = z.uuid();
const notFound = { ok: false, error: "not_found" } as const;
const line = (min: number, max: number) => z.string().transform(toStorable).pipe(z.string().trim().min(min).max(max).regex(/^[^\p{Cc}]*$/u));
const newsletterInput = z.object({
  name: line(1, 80),
  subject: line(1, 200),
  preheader: line(0, 200),
  listIds: z.array(id).max(50),
  segmentId: z.union([z.literal("").transform(() => null), id]),
  test: z.object({ subject: line(1, 200), share: z.coerce.number().int().min(10).max(100), hours: z.coerce.number().int().min(1).max(72) }).nullable(),
  // Checked element by element in `cleanDoc`; here only that it is not endless.
  doc: z.unknown().refine((doc) => (JSON.stringify(doc)?.length ?? 0) <= MAX_DOC_BYTES),
});
export type NewsletterFormInput = z.input<typeof newsletterInput>;
const invalid = (error: z.ZodError) => ({ ok: false, error: `newsletter_${String(error.issues[0]?.path[0] ?? "doc")}_invalid` }) as const;

async function member() {
  const { user, session } = await requireMember();
  return { user, id: user.id, allowed: ((tx) => stillSignedIn(tx, user.id, session.id)) satisfies Allowed };
}

export async function createNewsletterAction(from: { templateId: string } | { copyOf: string }, name: string) {
  const by = await member();
  const parsed = z.object({ from: z.union([z.object({ templateId: id }), z.object({ copyOf: id })]), name: line(1, 80) }).safeParse({ from, name });
  if (!parsed.success) return { ok: false, error: "newsletter_name_invalid" } as const;
  const result = await withoutQueryValues(createNewsletter(by.id, parsed.data.from, parsed.data.name, by.allowed));
  refresh();
  return result;
}

export async function saveNewsletterAction(newsletterId: string, input: NewsletterFormInput) {
  const by = await member();
  const target = id.safeParse(newsletterId);
  if (!target.success) return notFound;
  const parsed = newsletterInput.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const result = await withoutQueryValues(saveNewsletter(target.data, parsed.data, by.allowed));
  refresh();
  return result;
}

export async function deleteNewsletterAction(newsletterId: string) {
  const by = await member();
  const target = id.safeParse(newsletterId);
  if (!target.success) return notFound;
  const result = await withoutQueryValues(deleteNewsletter(target.data, by.allowed));
  refresh();
  return result;
}

/** What is on the screen, saved or not, to the member's own address. Up to a minute, called through `runLong`. */
export async function testNewsletterAction(newsletterId: string, input: NewsletterFormInput) {
  const { user } = await member();
  const target = id.safeParse(newsletterId);
  if (!target.success) return notFound;
  const parsed = newsletterInput.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  if (!allow(`mail-test:${user.id}`, 10, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const row = await getNewsletter(target.data);
  const brand = row && (await renderBrand(row.brandId));
  if (!row || !brand) return notFound;
  const made = makeContent(brand, "marketing", parsed.data, knownVariables("marketing", []));
  if (!made.ok) return made;
  const values = new Map([["firstName", user.name.split(" ")[0]], ["email", user.email]]);
  const result = await withoutQueryValues(sendTestMessage(row.brandId, "marketing", user.email, { subject: parsed.data.subject, html: made.html, text: made.text }, values));
  return result.ok ? ({ ok: true, to: user.email } as const) : result;
}

const MAX_AHEAD_MS = 60 * 86_400_000;
const startInput = z.object({ recipients: z.int().min(1), savedAt: z.date(), /** Warsaw time, or empty for now. */ at: z.union([z.literal(""), z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/)]) });
/** Goes out to everyone on the lists: takes the member's own password. */
export async function startNewsletterAction(newsletterId: string, input: z.input<typeof startInput>, ownPassword: string) {
  await requireMember();
  const parsed = z.object({ target: id, input: startInput }).safeParse({ target: newsletterId, input });
  if (!parsed.success) return { ok: false, error: "newsletter_time_invalid" } as const;
  const { target, input: { recipients, savedAt, at: wall } } = parsed.data;
  const at = wall ? atLocal(DAY_ZONE, wall) : null;
  if (wall && (!at || at.getTime() < Date.now() || at.getTime() > Date.now() + MAX_AHEAD_MS)) return { ok: false, error: "newsletter_time_invalid" } as const;
  const result = await withOwnPassword(ownPassword, (by, allowed) => startNewsletter(by.id, target, { recipients, savedAt, at }, allowed));
  if (result.ok && !at) after(() => sendDueMail());
  refresh();
  return result;
}

export async function pauseNewsletterAction(newsletterId: string) {
  return control(z.tuple([id]), [newsletterId], (by, target) => pauseNewsletter(target, by.allowed));
}
export async function resumeNewsletterAction(newsletterId: string, seen: Date | null) {
  return control(z.tuple([id, z.date().nullable()]), [newsletterId, seen], (by, target, at) => resumeNewsletter(target, at, by.allowed));
}
export async function stopNewsletterAction(newsletterId: string) {
  return control(z.tuple([id]), [newsletterId], (by, target) => stopNewsletter(by.id, target, by.allowed));
}
export async function stopBrandAction(brandId: string) {
  return control(z.tuple([id]), [brandId], (by, target) => stopBrand(by.id, target, by.allowed));
}
export async function resumeBrandAction(brandId: string, seen: Date) {
  return control(z.tuple([id, z.date()]), [brandId, seen], (by, target, at) => resumeBrand(by.id, target, at, by.allowed));
}

async function control<T extends unknown[]>(schema: z.ZodType<T>, input: unknown, change: (by: Awaited<ReturnType<typeof member>>, ...args: T) => Promise<Result>) {
  const by = await member();
  const parsed = schema.safeParse(input);
  if (!parsed.success) return notFound;
  const result = await withoutQueryValues(change(by, ...parsed.data));
  refresh();
  return result;
}
