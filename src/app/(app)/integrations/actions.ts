"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { LEAD_STATUSES } from "@/db/schema";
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
