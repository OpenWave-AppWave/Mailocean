"use client";

import { useTranslations } from "next-intl";
import { useTransition } from "react";
import { useToast } from "@/components/toast";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { useErrorText } from "@/lib/error-text";
import { decideAction } from "./actions";

export function Decide({ id, version, name, possible, erasure }: { id: string; version: string; name: string; possible: boolean; /** Approving deletes the contact, which cannot be taken back. */ erasure: boolean }) {
  const t = useTranslations("decisions");
  const cancel = useTranslations("common")("cancel");
  const errorText = useErrorText("decisions");
  const toast = useToast();
  const [pending, start] = useTransition();
  const decide = (approve: boolean) =>
    start(async () => {
      const result = await decideAction(approve, { id, version });
      toast(result.ok ? { title: t(approve ? (erasure ? "erased" : "approved") : erasure ? "kept" : "rejected") } : { title: errorText(result.error), variant: "error" });
    });
  return (
    <div className="flex flex-wrap gap-2">
      {possible && erasure && (
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button type="button" size="sm" variant="destructive" pending={pending} aria-label={t("eraseNamed", { name })}>
              {t("erase")}
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t("eraseTitle", { name })}</AlertDialogTitle>
              <AlertDialogDescription>{t("eraseBody")}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{cancel}</AlertDialogCancel>
              <AlertDialogAction variant="destructive" onClick={() => decide(true)}>
                {t("erase")}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
      {possible && !erasure && (
        <Button type="button" size="sm" pending={pending} aria-label={t("approveNamed", { name })} onClick={() => decide(true)}>
          {t("approve")}
        </Button>
      )}
      <Button type="button" size="sm" variant="secondary" pending={pending} aria-label={t(erasure ? "keepNamed" : "rejectNamed", { name })} onClick={() => decide(false)}>
        {t(erasure ? "keep" : "reject")}
      </Button>
    </div>
  );
}
