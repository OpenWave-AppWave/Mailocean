"use client";

import { cn } from "cn";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { NativeSelect } from "@/components/native-select";
import { LEAD_STATUSES } from "@/db/schema";
import { setStageAction } from "./actions";

/** The pipeline stage of a contact; "not a lead" takes it out of the pipeline. */
export function LeadStageSelect(props: {
  contactId: string;
  stage: string;
  label?: string;
  id?: string;
  className?: string;
  /** Sent to Hydrophone, which decides the stage. */
  disabled?: boolean;
  /** The board moves cards itself (optimistic, one shared status line); elsewhere the select saves directly. */
  onMove?: (stage: (typeof LEAD_STATUSES)[number] | null) => void;
}) {
  const { contactId, stage, label, id, className, onMove } = props;
  const t = useTranslations("crm");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [failed, setFailed] = useState<string>();
  return (
    <>
      <NativeSelect
        id={id}
        aria-label={label}
        value={stage}
        disabled={pending || props.disabled}
        className={cn(className)}
        onChange={(e) => {
          const next = e.target.value;
          if (onMove) return onMove((next || null) as (typeof LEAD_STATUSES)[number] | null);
          startTransition(async () => {
            const result = await setStageAction(contactId, next);
            setFailed(result.ok ? undefined : result.error === "managed_elsewhere" ? t("errors.managed_elsewhere") : t("moveFailed"));
            router.refresh();
          });
        }}
      >
        <option value="">{t("none")}</option>
        {LEAD_STATUSES.map((s) => (
          <option key={s} value={s}>
            {t(`stages.${s}`)}
          </option>
        ))}
      </NativeSelect>
      {!onMove && (
        <span role="status" className="text-xs text-destructive empty:hidden">
          {failed}
        </span>
      )}
    </>
  );
}
