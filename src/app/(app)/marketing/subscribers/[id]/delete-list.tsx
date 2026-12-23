"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { RemoveDialog } from "@/app/(app)/integrations/remove-dialog";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { useErrorText } from "@/lib/error-text";
import { deleteListAction, removeSubscriberAction } from "../actions";

export function DeleteList({ id, name }: { id: string; name: string }) {
  const t = useTranslations("marketing.subscribers");
  const errorText = useErrorText("marketing");
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  return (
    <RemoveDialog
      trigger={t("delete")}
      title={t("deleteTitle", { name })}
      body={t("deleteBody")}
      confirm={t("delete")}
      disabled={pending}
      onConfirm={() =>
        start(async () => {
          const result = await deleteListAction(id);
          if (!result.ok) return toast({ title: errorText(result.error), variant: "error" });
          toast({ title: t("deleted", { name }) });
          router.push("/marketing/subscribers");
        })
      }
    />
  );
}

export function RemoveSubscriber({ listId, contactId, email }: { listId: string; contactId: string; email: string }) {
  const t = useTranslations("marketing.subscribers");
  const errorText = useErrorText("marketing");
  const toast = useToast();
  const [pending, start] = useTransition();
  return (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      pending={pending}
      aria-label={t("removeFor", { email })}
      onClick={() =>
        start(async () => {
          const result = await removeSubscriberAction(listId, contactId);
          toast(result.ok ? { title: t("removed", { email }) } : { title: errorText(result.error), variant: "error" });
        })
      }
    >
      {t("remove")}
    </Button>
  );
}
