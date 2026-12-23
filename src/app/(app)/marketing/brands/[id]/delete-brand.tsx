"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { RemoveDialog } from "@/app/(app)/integrations/remove-dialog";
import { useToast } from "@/components/toast";
import { useErrorText } from "@/lib/error-text";
import { deleteBrandAction } from "../../actions";

export function DeleteBrand({ id, name }: { id: string; name: string }) {
  const t = useTranslations("marketing.brands");
  const errorText = useErrorText("marketing");
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  return (
    <RemoveDialog
      trigger={t("delete")}
      title={t("deleteTitle", { name })}
      body={t("deleteBody")}
      confirm={t("deleteConfirm")}
      disabled={pending}
      onConfirm={() =>
        start(async () => {
          const result = await deleteBrandAction(id);
          if (!result.ok) return toast({ title: errorText(result.error) });
          toast({ title: t("deleted", { name }) });
          router.push("/marketing/brands");
        })
      }
    />
  );
}
