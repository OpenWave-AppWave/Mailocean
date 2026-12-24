"use client";

import { useTranslations } from "next-intl";
import { Field } from "@/components/field";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import type { TriggerInput } from "./actions";

export const TRIGGERS = ["subscribed", "event"] as const;

/** What starts a series for a person. */
export function TriggerFields({ id, lists, value, onChange, disabled = false }: { id: string; lists: { value: string; label: string }[]; value: TriggerInput; onChange: (value: TriggerInput) => void; disabled?: boolean }) {
  const t = useTranslations("marketing.series");
  return (
    <>
      <div className="grid gap-1.5">
        <Label htmlFor={`${id}-trigger`}>{t("startsWhen")}</Label>
        <Select id={`${id}-trigger`} disabled={disabled} value={value.trigger} onValueChange={(kind) => onChange(kind === "event" ? { trigger: "event", event: "" } : { trigger: "subscribed", listId: lists[0]?.value ?? "" })} options={TRIGGERS.map((kind) => ({ value: kind, label: t(`triggers.${kind}`) }))} />
      </div>
      {value.trigger === "event" ? (
        <Field id={`${id}-event`} label={t("event")} help={t("eventHelp")} required maxLength={60} pattern="[a-z0-9][a-z0-9\-]*" spellCheck={false} className="font-mono" disabled={disabled} value={value.event} onChange={(e) => onChange({ trigger: "event", event: e.target.value.toLowerCase() })} />
      ) : (
        <div className="grid content-start gap-1.5">
          <Label htmlFor={`${id}-list`}>{t("list")}</Label>
          {lists.length ? <Select id={`${id}-list`} disabled={disabled} value={value.listId} onValueChange={(listId) => onChange({ trigger: "subscribed", listId })} options={lists} /> : <p className="text-sm text-text-secondary">{t("noLists")}</p>}
          <p className="text-xs text-muted-foreground">{t("listHelp")}</p>
        </div>
      )}
    </>
  );
}
