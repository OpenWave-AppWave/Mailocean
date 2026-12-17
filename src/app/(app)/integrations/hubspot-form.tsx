"use client";

import { useErrorText } from "@/lib/error-text";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { type FormEvent, useState, useTransition } from "react";
import { FormMessage } from "@/components/form-message";
import { NativeSelect } from "@/components/native-select";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { LEAD_STATUSES } from "@/db/schema";
import type { Pipeline } from "@/lib/hubspot";
import { suggestStageMap } from "@/lib/hubspot-stages";
import { saveHubspotAction } from "./actions";

type Stage = (typeof LEAD_STATUSES)[number];

export function HubspotForm({ pipelines, initial }: { pipelines: Pipeline[]; initial: { enabled: boolean; pipelineId: string; stageMap: Record<Stage, string> } }) {
  const t = useTranslations("integrations");
  const tc = useTranslations("common");
  const stages = useTranslations("crm.stages");
  const router = useRouter();
  const [values, setValues] = useState(initial);
  const [message, setMessage] = useState<{ error?: string; success?: string }>({});
  const [saving, startSaving] = useTransition();
  const [syncing, startSyncing] = useLongTask();
  const errorText = useErrorText("integrations");
  const pipeline = pipelines.find((p) => p.id === values.pipelineId) ?? pipelines[0];

  return (
    <form
      className="grid gap-4"
      onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        startSaving(async () => {
          setMessage({});
          const result = await saveHubspotAction(values);
          setMessage(result.ok ? { success: t("saved") } : { error: errorText(result.error) });
          router.refresh();
        });
      }}
    >
      <label className="flex items-center gap-2 text-sm font-medium">
        <input type="checkbox" className="size-4 accent-[var(--brand-ink)]" checked={values.enabled} onChange={(e) => setValues({ ...values, enabled: e.target.checked })} />
        {t("enabled")}
      </label>
      <div className="grid gap-1.5 sm:max-w-sm">
        <Label htmlFor="hubspot-pipeline">{t("pipeline")}</Label>
        <NativeSelect
          id="hubspot-pipeline"
          value={values.pipelineId}
          onChange={(e) => {
            const next = pipelines.find((p) => p.id === e.target.value);
            if (next) setValues({ ...values, pipelineId: next.id, stageMap: suggestStageMap(next) });
          }}
        >
          {pipelines.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </NativeSelect>
      </div>
      <fieldset className="grid gap-3">
        <legend className="mb-1 text-sm font-medium">{t("mapping")}</legend>
        <p className="text-xs text-text-secondary">{t("mappingHelp")}</p>
        <div className="grid gap-3 sm:grid-cols-2">
          {LEAD_STATUSES.map((stage) => (
            <div key={stage} className="grid gap-1.5">
              <Label htmlFor={`hubspot-stage-${stage}`}>{t("stageFor", { stage: stages(stage) })}</Label>
              <NativeSelect id={`hubspot-stage-${stage}`} value={values.stageMap[stage]} onChange={(e) => setValues({ ...values, stageMap: { ...values.stageMap, [stage]: e.target.value } })}>
                {pipeline?.stages.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </NativeSelect>
            </div>
          ))}
        </div>
      </fieldset>
      <div className="flex flex-wrap items-center gap-3">
        <Button pending={saving} type="submit">
          {saving ? tc("saving") : tc("save")}
        </Button>
        <Button
          type="button"
          variant="secondary"
          pending={syncing}
          disabled={!initial.enabled}
          onClick={() =>
            startSyncing(async () => {
              setMessage({});
              const result = await runLong("syncHubspot");
              setMessage(result.ok ? { success: t("synced", { pulled: result.summary.pulled + result.summary.created, pushed: result.summary.pushed, notes: result.summary.notes }) } : { error: errorText(result.error) });
              router.refresh();
            })
          }
        >
          {t("syncNow")}
        </Button>
        <FormMessage error={message.error} success={message.success} />
      </div>
    </form>
  );
}
