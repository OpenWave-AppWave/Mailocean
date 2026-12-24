"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { z } from "zod";
import { MAIL_STREAMS } from "@/db/schema";
import { TONES } from "@/lib/ai-draft";
import { getProduct } from "@/lib/campaigns";
import { toStorable } from "@/lib/contact-import";
import { withoutQueryValues } from "@/lib/db";
import { cleanDoc, MAX_DOC_BYTES } from "@/lib/mailing/content";
import { writeCopy } from "@/lib/mailing/copy";
import { READY_IDS, readyTemplate } from "@/lib/mailing/ready-templates";
import { deleteTemplate, getTemplate, knownVariables, listTemplates, makeContent, renderBrand, saveTemplate } from "@/lib/mailing/templates";
import { sendTestMessage } from "@/lib/mailing/test-message";
import { withOwnPassword } from "@/lib/own-password";
import { allow } from "@/lib/rate-limit";
import { requireMember } from "@/lib/session";
import { stillSignedIn, type Allowed } from "@/lib/team";

const refresh = () => revalidatePath("/marketing", "layout");
const id = z.uuid();
const asked = (user: { id: string }, session: { id: string }): Allowed => (tx) => stillSignedIn(tx, user.id, session.id);

const line = (min: number, max: number) => z.string().transform(toStorable).pipe(z.string().trim().min(min).max(max).regex(/^[^\p{Cc}]*$/u));
const templateInput = z.object({
  name: line(1, 80),
  key: z.union([z.literal("").transform(() => null), z.string().regex(/^[a-z0-9][a-z0-9-]{0,59}$/)]),
  subject: line(1, 200),
  preheader: line(0, 200),
  // Checked element by element in `cleanDoc`; here only that it is not endless.
  doc: z.unknown().refine((doc) => (JSON.stringify(doc)?.length ?? 0) <= MAX_DOC_BYTES),
  values: z.array(z.object({ name: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/), type: z.enum(["text", "link"]), required: z.boolean(), example: line(0, 500) })).max(30),
});
export type TemplateFormInput = z.input<typeof templateInput>;

/** The first free of "Name", "Name 2", "Name 3" … */
const free = (wanted: string, taken: (string | null)[], join: string) => {
  const used = new Set(taken.map((name) => name?.toLowerCase()));
  let name = wanted;
  for (let n = 2; used.has(name.toLowerCase()); n++) name = `${wanted}${join}${n}`;
  return name;
};

/** Starts a brand's template from a ready one, or from another of its templates. */
export async function createTemplateAction(from: { brandId: string; ready: string } | { copyOf: string }) {
  const { user, session } = await requireMember();
  const parsed = z.union([z.object({ brandId: id, ready: z.enum(READY_IDS) }), z.object({ copyOf: id })]).safeParse(from);
  if (!parsed.success) return { ok: false, error: "not_found" } as const;
  const source = "copyOf" in parsed.data ? await getTemplate(parsed.data.copyOf) : null;
  const brandId = "brandId" in parsed.data ? parsed.data.brandId : source?.brandId;
  const brand = brandId ? await renderBrand(brandId) : null;
  if (!brandId || !brand) return { ok: false, error: "not_found" } as const;
  const mine = await listTemplates(brandId);
  let start;
  if (source) start = { kind: source.kind, name: source.name, key: source.key, values: source.values, subject: source.subject, preheader: source.preheader, doc: source.doc };
  else {
    const ready = (parsed.data as { ready: (typeof READY_IDS)[number] }).ready;
    const made = readyTemplate(ready, brand.locale, brand.website ?? "https://example.com");
    start = { kind: made.stream, name: (await getTranslations("marketing.templates"))(`ready.${ready}`), key: made.key ?? null, values: made.values ?? [], ...made.content };
  }
  const { kind, ...content } = start;
  const result = await withoutQueryValues(
    saveTemplate(user.id, { brandId, kind }, { ...content, name: free(content.name.slice(0, 74), mine.map((m) => m.name), " "), key: content.key && free(content.key.slice(0, 54), mine.map((m) => m.key), "-") }, asked(user, session)),
  );
  refresh();
  return result;
}

export async function saveTemplateAction(templateId: string, input: TemplateFormInput, ownPassword = "") {
  const { user, session } = await requireMember();
  const target = id.safeParse(templateId);
  if (!target.success) return { ok: false, error: "not_found" } as const;
  const parsed = templateInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: `template_${String(parsed.error.issues[0]?.path[0] ?? "invalid")}_invalid` } as const;
  const result = ownPassword
    ? await withOwnPassword<{ id: string }>(ownPassword, (by, allowed) => saveTemplate(by.id, { id: target.data }, parsed.data, allowed, true))
    : await withoutQueryValues(saveTemplate(user.id, { id: target.data }, parsed.data, asked(user, session)));
  refresh();
  return result;
}

export async function deleteTemplateAction(templateId: string) {
  const { user, session } = await requireMember();
  const target = id.safeParse(templateId);
  if (!target.success) return { ok: false, error: "not_found" } as const;
  const result = await withoutQueryValues(deleteTemplate(target.data, asked(user, session)));
  refresh();
  return result;
}

/** What is on the screen, saved or not, to the member's own address. Up to a minute, called through `runLong`. */
export async function testTemplateAction(templateId: string, input: TemplateFormInput) {
  const { user } = await requireMember();
  const target = id.safeParse(templateId);
  const parsed = templateInput.safeParse(input);
  if (!target.success) return { ok: false, error: "not_found" } as const;
  if (!parsed.success) return { ok: false, error: `template_${String(parsed.error.issues[0]?.path[0] ?? "invalid")}_invalid` } as const;
  if (!allow(`mail-test:${user.id}`, 10, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const template = await getTemplate(target.data);
  const brand = template && (await renderBrand(template.brandId));
  if (!template || !brand) return { ok: false, error: "not_found" } as const;
  const { values, subject } = parsed.data;
  const made = makeContent(brand, template.kind, parsed.data, knownVariables(template.kind, values));
  if (!made.ok) return made;
  const examples = new Map<string, string>(template.kind === "transactional" ? values.map((v) => [v.name, v.example]) : [["firstName", user.name.split(" ")[0]], ["email", user.email]]);
  const result = await withoutQueryValues(sendTestMessage(template.brandId, template.kind, user.email, { subject, html: made.html, text: made.text }, examples));
  return result.ok ? ({ ok: true, to: user.email } as const) : result;
}

const copyInput = z.object({ kind: z.enum(MAIL_STREAMS), topic: z.string().transform(toStorable).pipe(z.string().trim().min(3).max(1000)), productId: z.union([z.literal("").transform(() => null), id]), tone: z.enum(TONES), subject: z.string().max(200), preheader: z.string().max(200), doc: z.unknown() });
export type CopyRequest = z.input<typeof copyInput>;
/** New words for the message on the screen, saved or not. Nothing is stored. Up to a minute, called through `runLong`. */
export async function writeCopyAction(brandId: string, input: CopyRequest) {
  const { user } = await requireMember();
  const parsed = copyInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.path[0] === "topic" ? "copy_topic_invalid" : "content_invalid" } as const;
  const { kind, productId, doc, ...rest } = parsed.data;
  const checked = cleanDoc(doc);
  if (!checked.ok) return checked;
  const brand = id.safeParse(brandId).success ? await renderBrand(brandId) : null;
  if (!brand) return { ok: false, error: "not_found" } as const;
  const found = productId ? await getProduct(productId) : null;
  // Each one is a paid model call.
  if (!allow(`ai-mail:${user.id}`, 20, 60 * 60_000)) return { ok: false, error: "rate_limited" } as const;
  const product = found && { name: found.name, description: found.description, url: null, benefits: found.benefits, leadMagnet: found.leadMagnet, proof: found.proof };
  return writeCopy({ ...rest, stream: kind, locale: brand.locale, brand: brand.name, product, doc: checked.doc });
}
