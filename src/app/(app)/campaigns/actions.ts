"use server";

import { revalidatePath } from "next/cache";
import { getLocale } from "next-intl/server";
import { z } from "zod";
import { draftSequence } from "@/lib/ai-draft";
import {
  createCampaign,
  deleteCampaign,
  deleteProduct,
  getCampaign,
  getProduct,
  getSequence,
  previewCampaign,
  saveAudience,
  saveProduct,
  saveSchedule,
  saveSequence,
  saveValueMessage,
  searchAudience,
  updateCampaignSettings,
} from "@/lib/campaigns";
import { toStorable } from "@/lib/contact-import";
import { withoutQueryValues } from "@/lib/db";
import { allow } from "@/lib/rate-limit";
import { apifyConfigured } from "@/lib/apify";
import { estimate, listLines, requestLines, saveSettings, setLine } from "@/lib/personalization";
import { PERSONALIZATION_SOURCES } from "@/db/schema";
import { launchCampaign, pauseCampaign, sendTest } from "@/lib/sending";
import { requireMember } from "@/lib/session";
import { toTemplateText } from "@/lib/template";

const id = z.uuid();
const text = (max: number) => z.string().max(max).transform((s) => toStorable(s).trim());
const optionalText = (max: number) => text(max).transform((s) => s || null);
const name = (max: number) => text(max).pipe(z.string().min(1));
const templateText = (max: number) => z.string().max(max).transform((s) => toTemplateText(toStorable(s)));
const refresh = () => revalidatePath("/campaigns", "layout");

const productInput = z.object({
  name: name(100),
  description: text(4000),
  url: z
    .string()
    .trim()
    .max(500)
    .transform((s) => s || null)
    .pipe(z.url({ protocol: /^https?$/ }).nullable()),
  benefits: optionalText(2000),
});
export type ProductFormInput = z.input<typeof productInput>;

export async function saveProductAction(productId: string | null, input: ProductFormInput) {
  const { user } = await requireMember();
  const parsed = productInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid_product" } as const;
  if (productId !== null && !id.safeParse(productId).success) return { ok: false, error: "not_found" } as const;
  const result = await withoutQueryValues(saveProduct(user.id, productId, parsed.data));
  refresh();
  return result;
}

export async function deleteProductAction(productId: string) {
  await requireMember();
  if (!id.safeParse(productId).success) return { ok: false, error: "not_found" } as const;
  const result = await deleteProduct(productId);
  refresh();
  return result;
}

export async function createCampaignAction(input: { name: string; productId: string }) {
  const { user } = await requireMember();
  const campaignName = name(120).safeParse(input.name);
  const productId = id.or(z.literal("")).safeParse(input.productId);
  if (!campaignName.success || !productId.success) return { ok: false, error: "invalid_campaign" } as const;
  const result = await withoutQueryValues(createCampaign(user.id, campaignName.data, productId.data || null));
  refresh();
  return result;
}

export async function updateCampaignSettingsAction(campaignId: string, input: { name: string; productId: string; audience: string; unsubscribeText: string }) {
  await requireMember();
  const parsed = z
    .object({ name: name(120), productId: id.or(z.literal("")), audience: optionalText(2000), unsubscribeText: optionalText(300).transform((s) => s && s.replace(/\s+/g, " ")) })
    .safeParse(input);
  if (!id.safeParse(campaignId).success) return { ok: false, error: "not_found" } as const;
  if (!parsed.success) return { ok: false, error: "invalid_campaign" } as const;
  const result = await withoutQueryValues(updateCampaignSettings(campaignId, { ...parsed.data, productId: parsed.data.productId || null }));
  refresh();
  return result;
}

const sequenceInput = z
  .array(
    z.object({
      id: id.optional(),
      delayDays: z.number().int().min(0).max(60),
      variants: z.array(z.object({ id: id.optional(), subject: templateText(200), body: templateText(10_000), imageId: id.nullable().optional() })).min(1).max(5),
    }),
  )
  .min(1)
  .max(10);
export type SequenceFormInput = z.input<typeof sequenceInput>;

export async function saveSequenceAction(campaignId: string, steps: SequenceFormInput) {
  await requireMember();
  const parsed = sequenceInput.safeParse(steps);
  if (!id.safeParse(campaignId).success) return { ok: false, error: "not_found" } as const;
  if (!parsed.success) return { ok: false, error: "invalid_sequence" } as const;
  const result = await withoutQueryValues(saveSequence(campaignId, parsed.data));
  if (!result.ok) return result;
  refresh();
  return { ok: true, steps: await getSequence(campaignId) } as const;
}

const valueMessageInput = z.object({
  body: templateText(10_000).transform((s) => s.trim() || null),
  imageId: id.nullable(),
  attachmentId: id.nullable(),
});

export async function saveValueMessageAction(campaignId: string, input: z.input<typeof valueMessageInput>) {
  await requireMember();
  const parsed = valueMessageInput.safeParse(input);
  if (!id.safeParse(campaignId).success) return { ok: false, error: "not_found" } as const;
  if (!parsed.success) return { ok: false, error: "invalid_campaign" } as const;
  const result = await saveValueMessage(campaignId, parsed.data);
  refresh();
  return result;
}

export async function saveAudienceAction(campaignId: string, input: { listIds: string[]; mailboxIds: string[] }) {
  await requireMember();
  const parsed = z.object({ listIds: z.array(id).max(100), mailboxIds: z.array(id).max(1000) }).safeParse(input);
  if (!id.safeParse(campaignId).success) return { ok: false, error: "not_found" } as const;
  if (!parsed.success) return { ok: false, error: "invalid_list" } as const;
  const result = await saveAudience(campaignId, parsed.data.listIds, parsed.data.mailboxIds);
  refresh();
  return result;
}

const TIME_ZONES = new Set(Intl.supportedValuesOf("timeZone"));
const scheduleInput = z
  .object({
    timeZone: z.string().refine((tz) => TIME_ZONES.has(tz)),
    sendDays: z.array(z.number().int().min(0).max(6)).min(1).max(7),
    windowStart: z.number().int().min(0).max(1439),
    windowEnd: z.number().int().min(1).max(1440),
    dailyNewLimit: z.number().int().min(1).max(1000),
    businessDays: z.boolean(),
    stopOnCompanyReply: z.boolean(),
  })
  .refine((s) => s.windowStart < s.windowEnd);
export type ScheduleFormInput = z.input<typeof scheduleInput>;

export async function saveScheduleAction(campaignId: string, input: ScheduleFormInput) {
  await requireMember();
  const parsed = scheduleInput.safeParse(input);
  if (!id.safeParse(campaignId).success) return { ok: false, error: "not_found" } as const;
  if (!parsed.success) return { ok: false, error: "invalid_schedule" } as const;
  const result = await saveSchedule(campaignId, parsed.data);
  refresh();
  return result;
}

export async function deleteCampaignAction(campaignId: string) {
  await requireMember();
  if (!id.safeParse(campaignId).success) return { ok: false, error: "not_found" } as const;
  const result = await deleteCampaign(campaignId);
  refresh();
  return result;
}

export async function searchAudienceAction(campaignId: string, q: string) {
  await requireMember();
  if (!id.safeParse(campaignId).success) return [];
  return withoutQueryValues(searchAudience(campaignId, String(q).trim().slice(0, 100)));
}

export async function previewAction(campaignId: string, contactId: string, mailboxId: string | null) {
  const { user } = await requireMember();
  // Rendering every step and variant is the most expensive read here.
  if (!allow(`preview:${user.id}`, 60, 60_000)) return null;
  if (!id.safeParse(campaignId).success || !id.safeParse(contactId).success || (mailboxId !== null && !id.safeParse(mailboxId).success)) return null;
  return withoutQueryValues(previewCampaign(campaignId, contactId, mailboxId));
}

export async function aiDraftAction(campaignId: string, input: { steps: number; language: "pl" | "en" }) {
  const { user } = await requireMember();
  const parsed = z.object({ steps: z.number().int().min(1).max(5), language: z.enum(["pl", "en"]) }).safeParse(input);
  if (!id.safeParse(campaignId).success || !parsed.success) return { ok: false, error: "invalid_campaign" } as const;
  const data = await getCampaign(campaignId);
  if (!data) return { ok: false, error: "not_found" } as const;
  const product = data.productId ? await getProduct(data.productId) : null;
  if (!product) return { ok: false, error: "no_product" } as const;
  // Each draft is a paid model call.
  if (!allow(`ai-draft:${user.id}`, 10, 60 * 60 * 1000)) return { ok: false, error: "rate_limited" } as const;
  return draftSequence({
    product: { name: product.name, description: product.description, url: product.url, benefits: product.benefits },
    audience: data.audience ?? "",
    steps: parsed.data.steps,
    language: parsed.data.language,
  });
}

export async function launchCampaignAction(campaignId: string) {
  await requireMember();
  if (!id.safeParse(campaignId).success) return { ok: false, error: "not_found" } as const;
  const result = await launchCampaign(campaignId, (await getLocale()) === "en" ? "en" : "pl");
  refresh();
  return result;
}

export async function pauseCampaignAction(campaignId: string) {
  await requireMember();
  if (!id.safeParse(campaignId).success) return { ok: false, error: "not_found" } as const;
  const result = await pauseCampaign(campaignId);
  refresh();
  return result;
}

/** Sends one rendered step to the signed-in member's own address. */
export async function sendTestAction(input: { campaignId: string; contactId: string; mailboxId: string; stepIndex: number; variantIndex: number }) {
  const { user } = await requireMember();
  const parsed = z
    .object({ campaignId: id, contactId: id, mailboxId: id, stepIndex: z.number().int().min(0).max(9), variantIndex: z.number().int().min(0).max(4) })
    .safeParse(input);
  if (!parsed.success) return { ok: false, error: "not_found" } as const;
  // Each test is a real SMTP send from a team mailbox.
  if (!allow(`test-send:${user.id}`, 10, 60_000)) return { ok: false, error: "rate_limited" } as const;
  return withoutQueryValues(sendTest({ ...parsed.data, to: user.email }));
}

// ---- Personalization (feature 011)

const personalizationInput = z.object({
  prompt: optionalText(1000),
  sources: z.array(z.enum(PERSONALIZATION_SOURCES)).max(PERSONALIZATION_SOURCES.length),
});
const scope = z.enum(["missing", "all"]);

export async function savePersonalizationAction(campaignId: string, input: z.input<typeof personalizationInput>) {
  await requireMember();
  const parsed = personalizationInput.safeParse(input);
  if (!id.safeParse(campaignId).success) return { ok: false, error: "not_found" } as const;
  if (!parsed.success) return { ok: false, error: "invalid_campaign" } as const;
  if (!(await apifyConfigured()) && parsed.data.sources.some((s) => s !== "website")) return { ok: false, error: "apify_not_configured" } as const;
  const result = await saveSettings(campaignId, { prompt: parsed.data.prompt, sources: [...new Set(parsed.data.sources)] });
  refresh();
  return result;
}

export async function estimateLinesAction(campaignId: string, requested: "missing" | "all") {
  await requireMember();
  if (!id.safeParse(campaignId).success || !scope.safeParse(requested).success) return null;
  return withoutQueryValues(estimate(campaignId, requested));
}

export async function requestLinesAction(campaignId: string, requested: "missing" | "all") {
  const { user } = await requireMember();
  if (!id.safeParse(campaignId).success || !scope.safeParse(requested).success) return { ok: false, error: "not_found" } as const;
  // Each request can start paid scraping and model calls.
  if (!allow(`personalize:${user.id}`, 20, 60 * 60 * 1000)) return { ok: false, error: "personalize_rate_limited" } as const;
  const result = await withoutQueryValues(requestLines(campaignId, requested));
  refresh();
  return result;
}

export async function regenerateLineAction(campaignId: string, contactId: string) {
  const { user } = await requireMember();
  if (!id.safeParse(campaignId).success || !id.safeParse(contactId).success) return { ok: false, error: "not_found" } as const;
  if (!allow(`personalize-one:${user.id}`, 120, 60 * 60 * 1000)) return { ok: false, error: "personalize_rate_limited" } as const;
  return withoutQueryValues(requestLines(campaignId, { contactId }));
}

export async function setLineAction(campaignId: string, contactId: string, line: string) {
  await requireMember();
  if (!id.safeParse(campaignId).success || !id.safeParse(contactId).success) return { ok: false, error: "not_found" } as const;
  if (!z.string().max(1000).safeParse(line).success) return { ok: false, error: "invalid_line" } as const;
  const result = await withoutQueryValues(setLine(campaignId, contactId, line));
  return result.ok ? result : ({ ok: false, error: result.error === "invalid_input" ? "invalid_line" : result.error } as const);
}

export async function listLinesAction(campaignId: string, filter: "all" | "pending" | "failed" | "edited", page: number) {
  await requireMember();
  const parsed = z.object({ filter: z.enum(["all", "pending", "failed", "edited"]), page: z.number().int().min(0).max(10_000) }).safeParse({ filter, page });
  if (!id.safeParse(campaignId).success || !parsed.success) return null;
  return withoutQueryValues(listLines(campaignId, parsed.data.filter, parsed.data.page));
}
