"use client";

import { useTranslations } from "next-intl";
import { useRef, useState, useTransition } from "react";
import { FormMessage } from "@/components/form-message";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { useErrorText } from "@/lib/error-text";
import { endRemovedMailboxConversationsAction } from "../actions";

/** The way out when a mailbox was removed for good: its people get nothing more from this campaign. */
export function EndConversations({ campaignId, count }: { campaignId: string; count: number }) {
  const t = useTranslations();
  const errorText = useErrorText("campaigns.errors");
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string>();
  const ended = useRef(false);
  const [pending, start] = useTransition();
  return (
    <AlertDialog
      open={open}
      onOpenChange={(opened) => {
        setOpen(opened);
        setError(undefined);
      }}
    >
      <AlertDialogTrigger asChild>
        <Button type="button" variant="secondary" className="justify-self-start">
          {t("campaigns.launch.endConversations", { count })}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent
        // Ended, the button is gone as well: the page's content takes the focus.
        onCloseAutoFocus={(event) => {
          if (!ended.current) return;
          event.preventDefault();
          document.getElementById("main")?.focus({ preventScroll: true });
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{t("campaigns.launch.endTitle", { count })}</AlertDialogTitle>
          <AlertDialogDescription>{t("campaigns.launch.endBody")}</AlertDialogDescription>
        </AlertDialogHeader>
        <FormMessage error={error} />
        <AlertDialogFooter>
          <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
          <Button
            type="button"
            variant="destructive"
            pending={pending}
            disabled={error !== undefined}
            onClick={() =>
              start(async () => {
                const result = await endRemovedMailboxConversationsAction(campaignId, count);
                if (!result.ok) return setError(errorText(result.error));
                ended.current = true;
                setOpen(false);
              })
            }
          >
            {t("campaigns.launch.endConfirm")}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
