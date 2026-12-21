"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { LiveFilterForm } from "@/components/live-filter-form";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";

/** Period of a statistics panel: 7 / 30 / 90 days or a custom range (applied once both dates are set). */
export function StatsRangeForm({ preset, from, to, today }: { preset: number | null; from: string; to: string; today: string }) {
  const t = useTranslations("stats");
  const [custom, setCustom] = useState(preset === null);
  return (
    <LiveFilterForm role={undefined} className="flex flex-wrap items-end gap-3" aria-label={t("filters")}>
      <div className="grid gap-1.5">
        <Label htmlFor="stats-days">{t("period")}</Label>
        <Select
          id="stats-days"
          name="days"
          defaultValue={preset === null ? "custom" : String(preset)}
          onValueChange={(value) => setCustom(value === "custom")}
          options={[...[7, 30, 90].map((d) => ({ value: String(d), label: t("lastDays", { count: d }) })), { value: "custom", label: t("custom") }]}
          allValue="30"
          className="w-44"
        />
      </div>
      {custom && (
        <>
          <div className="grid gap-1.5">
            <Label htmlFor="stats-from">{t("from")}</Label>
            <Input id="stats-from" name="from" type="date" max={today} defaultValue={from} className="w-40" />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="stats-to">{t("to")}</Label>
            <Input id="stats-to" name="to" type="date" max={today} defaultValue={to} className="w-40" />
          </div>
        </>
      )}
    </LiveFilterForm>
  );
}
