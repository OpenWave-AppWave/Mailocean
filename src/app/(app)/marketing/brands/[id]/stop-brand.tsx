"use client";

import { useTranslations } from "next-intl";
import { resumeBrandAction, stopBrandAction } from "@/app/(app)/marketing/newsletters/actions";
import { StopSwitch } from "@/components/stop-switch";
import { useToast } from "@/components/toast";
import { useErrorText } from "@/lib/error-text";

/** One button for everything the brand sends. No question before a stop: when it is needed, it is needed now. */
export function StopBrand({ id, name, stopped }: { id: string; name: string; stopped: boolean }) {
  const t = useTranslations("marketing.brands");
  const errorText = useErrorText("marketing");
  const toast = useToast();
  return (
    <StopSwitch
      end
      stopped={stopped}
      stopLabel={t("stopAll")}
      onStop={async () => {
        const result = await stopBrandAction(id);
        toast(result.ok ? { title: t("stoppedAll") } : { title: errorText(result.error), variant: "error" });
      }}
      label={t("resumeAll")}
      title={t("resumeAllTitle", { name })}
      what={{ kind: "brand", id }}
      errorText={errorText}
      onResume={async ([seen]) => {
        const result = await resumeBrandAction(id, seen.at as Date);
        if (result.ok) toast({ title: t("resumedAll") });
        return result;
      }}
    />
  );
}
