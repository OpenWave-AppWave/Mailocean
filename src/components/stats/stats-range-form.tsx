"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { LiveFilterForm } from "@/components/live-filter-form";
import { NativeSelect } from "@/components/native-select";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/** Period of a statistics panel: 7 / 30 / 90 days or a custom range (applied once both dates are set). */
export function StatsRangeForm({ preset, from, to, today }: { preset: number | null; from: string; to: string; today: string }) {
  const t = useTranslations("stats");
  const [custom, setCustom] = useState(preset === null);
  return (
    <LiveFilterForm role={undefined} className="flex flex-wrap items-end gap-3" aria-label={t("filters")}>
      <div className="grid gap-1.5">
        <Label htmlFor="stats-days">{t("period")}</Label>
        <NativeSelect id="stats-days" name="days" defaultValue={preset === null ? "custom" : String(preset)} onChange={(e) => setCustom(e.target.value === "custom")}>
          {[7, 30, 90].map((d) => (
            <option key={d} value={d}>
              {t("lastDays", { count: d })}
            </option>
          ))}
          <option value="custom">{t("custom")}</option>
        </NativeSelect>
      </div>
      {custom && (
        <>
          <div className="grid animate-enter gap-1.5">
            <Label htmlFor="stats-from">{t("from")}</Label>
            <Input id="stats-from" name="from" type="date" max={today} defaultValue={from} className="w-40" />
          </div>
          <div className="grid animate-enter gap-1.5">
            <Label htmlFor="stats-to">{t("to")}</Label>
            <Input id="stats-to" name="to" type="date" max={today} defaultValue={to} className="w-40" />
          </div>
        </>
      )}
    </LiveFilterForm>
  );
}
