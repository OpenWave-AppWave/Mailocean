"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { LEAD_STATUSES } from "@/db/schema";
import { aiModel, clearSecret, KEY_SHAPE, MODEL_ID, SECRET_NAMES, setAiModel, setSecret } from "@/lib/app-secrets";
import { checkModel, listModels } from "@/lib/openai";
import { withoutQueryValues } from "@/lib/db";
import { hubspotSettings, runHubspotSync, saveHubspotSettings } from "@/lib/hubspot-sync";
import { allow } from "@/lib/rate-limit";
import { requireMember } from "@/lib/session";

const settingsInput = z.object({
  enabled: z.boolean(),
  pipelineId: z.string().min(1).max(100),
  stageMap: z.object(Object.fromEntries(LEAD_STATUSES.map((s) => [s, z.string().min(1).max(100)]))),
});

export async function saveHubspotAction(input: z.input<typeof settingsInput>) {
  const { user } = await requireMember();
  // Saving reads the account's pipelines from HubSpot.
  if (!allow(`hubspot-save:${user.id}`, 10, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const parsed = settingsInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid_mapping" } as const;
  const result = await withoutQueryValues(saveHubspotSettings(user.id, parsed.data));
  revalidatePath("/integrations");
  return result;
}

export async function syncHubspotAction() {
  const { user } = await requireMember();
  // A sync reads and writes many records in HubSpot: at most twice a minute per member.
  if (!allow(`hubspot-sync:${user.id}`, 2, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const summary = await withoutQueryValues(runHubspotSync());
  revalidatePath("/integrations");
  if (!summary) return { ok: false, error: (await hubspotSettings()).row?.enabled ? "busy" : "not_enabled" } as const;
  return summary.error ? ({ ok: false, error: "sync_failed" } as const) : ({ ok: true, summary } as const);
}

const secretInput = z.object({
  name: z.enum(SECRET_NAMES),
  // Keys are opaque tokens: no spaces, bounded.
  value: z.string().trim().regex(KEY_SHAPE),
});

/** Verifies a key with its provider, then saves it encrypted in place of the server setting. */
export async function saveSecretAction(input: { name: string; value: string }) {
  const { user } = await requireMember();
  // Each save calls the provider: shares the outbound-check budget.
  if (!allow(`mail-test:${user.id}`, 10, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const parsed = secretInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid_key" } as const;
  const result = await withoutQueryValues(setSecret(parsed.data.name, parsed.data.value, user.id));
  revalidatePath("/", "layout");
  return result;
}

export async function clearSecretAction(name: string) {
  const { user } = await requireMember();
  const parsed = z.enum(SECRET_NAMES).safeParse(name);
  if (!parsed.success) return { ok: false, error: "not_found" } as const;
  const result = await withoutQueryValues(clearSecret(parsed.data, user.id));
  revalidatePath("/", "layout");
  return result;
}

/** Switches the OpenAI model for every AI feature after a test request with the app's own options. */
export async function saveModelAction(model: string) {
  const { user } = await requireMember();
  // Listing models and the test request both call OpenAI.
  if (!allow(`mail-test:${user.id}`, 10, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const parsed = z.string().regex(MODEL_ID).safeParse(model);
  if (!parsed.success) return { ok: false, error: "model_unknown" } as const;
  // Nothing to switch: no test request, no history entry.
  if (parsed.data === (await withoutQueryValues(aiModel()))) return { ok: true } as const;
  const models = await listModels();
  if (!models) return { ok: false, error: "models_unavailable" } as const;
  if (!models.includes(parsed.data)) return { ok: false, error: "model_unknown" } as const;
  if (!(await checkModel(parsed.data))) return { ok: false, error: "model_unusable" } as const;
  await withoutQueryValues(setAiModel(parsed.data, user.id));
  revalidatePath("/", "layout");
  return { ok: true } as const;
}
