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
import { allowColdMailAction } from "../actions";

/** Says why campaigns leave this person out, and lets a member decide otherwise for them alone. */
export function NewsletterOnly({ contactId }: { contactId: string }) {
  const t = useTranslations("contacts.newsletterOnly");
  const tc = useTranslations("common");
  const errorText = useErrorText("contacts");
  const toast = useToast();
  const [pending, start] = useTransition();
  return (
    <div className="grid justify-items-start gap-2 text-sm">
      <p className="max-w-prose">{t("note")}</p>
      <AlertDialog>
        <AlertDialogTrigger asChild>
          <Button type="button" variant="secondary" disabled={pending}>
            {t("allow")}
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("title")}</AlertDialogTitle>
            <AlertDialogDescription>{t("body")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{tc("cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() =>
                start(async () => {
                  const result = await allowColdMailAction(contactId);
                  toast({ title: result.ok ? t("allowed") : errorText(result.error) });
                })
              }
            >
              {t("confirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
