"use client";

import { useTranslations } from "next-intl";
import { useTransition } from "react";
import { stopBrandAction } from "@/app/(app)/marketing/newsletters/actions";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { useErrorText } from "@/lib/error-text";

/** One button for everything the brand sends. No question first: when it is needed, it is needed now, and it can be undone. */
export function StopBrand({ id, stopped }: { id: string; stopped: boolean }) {
  const t = useTranslations("marketing.brands");
  const errorText = useErrorText("marketing");
  const toast = useToast();
  const [pending, start] = useTransition();
  return (
    <Button
      type="button"
      variant="secondary"
      pending={pending}
      onClick={() =>
        start(async () => {
          const result = await stopBrandAction(id, !stopped);
          toast({ title: result.ok ? t(stopped ? "resumedAll" : "stoppedAll") : errorText(result.error) });
        })
      }
    >
      {t(stopped ? "resumeAll" : "stopAll")}
    </Button>
  );
}
