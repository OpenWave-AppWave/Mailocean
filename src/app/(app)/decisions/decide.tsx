"use client";

import { useTranslations } from "next-intl";
import { useTransition } from "react";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { useErrorText } from "@/lib/error-text";
import { decideAction } from "./actions";

export function Decide({ id, version, name, possible }: { id: string; version: string; name: string; possible: boolean }) {
  const t = useTranslations("decisions");
  const errorText = useErrorText("decisions.errors");
  const toast = useToast();
  const [pending, start] = useTransition();
  const decide = (approve: boolean) =>
    start(async () => {
      const result = await decideAction(approve, { id, version });
      toast(result.ok ? { title: t(approve ? "approved" : "rejected") } : { title: errorText(result.error), variant: "error" });
    });
  return (
    <div className="flex flex-wrap gap-2">
      {possible && (
        <Button type="button" size="sm" pending={pending} aria-label={t("approveNamed", { name })} onClick={() => decide(true)}>
          {t("approve")}
        </Button>
      )}
      <Button type="button" size="sm" variant="secondary" pending={pending} aria-label={t("rejectNamed", { name })} onClick={() => decide(false)}>
        {t("reject")}
      </Button>
    </div>
  );
}
