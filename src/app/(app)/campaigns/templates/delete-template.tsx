"use client";

import { useTranslations } from "next-intl";
import { useErrorText } from "@/lib/error-text";
import { useState, useTransition } from "react";
import { FormMessage } from "@/components/form-message";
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
import { deleteTemplateAction } from "../actions";

export function DeleteTemplate({ id, name }: { id: string; name: string }) {
  const t = useTranslations();
  const errorText = useErrorText("campaigns");
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  return (
    <>
      <AlertDialog>
        <AlertDialogTrigger asChild>
          <Button type="button" size="sm" variant="ghost" className="text-destructive" pending={pending} aria-label={t("campaigns.templates.deleteLabel", { name })}>
            {t("campaigns.templates.delete")}
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("campaigns.templates.deleteTitle", { name })}</AlertDialogTitle>
            <AlertDialogDescription>{t("campaigns.templates.deleteBody")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() =>
                startTransition(async () => {
                  const result = await deleteTemplateAction(id);
                  if (!result.ok) setError(errorText(result.error));
                })
              }
            >
              {t("campaigns.templates.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {error && <FormMessage error={error} />}
    </>
  );
}
