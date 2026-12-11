"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { NativeSelect } from "@/components/native-select";
import { LEAD_STATUSES } from "@/db/schema";
import { setLeadStatusAction } from "../actions";

export function LeadStatusSelect({ contactId, status, label }: { contactId: string; status: string; label: string }) {
  const t = useTranslations("inbox.leads");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <NativeSelect
      aria-label={label}
      value={status}
      disabled={pending}
      onChange={(e) =>
        startTransition(async () => {
          await setLeadStatusAction(contactId, e.target.value);
          router.refresh();
        })
      }
    >
      <option value="">{t("none")}</option>
      {LEAD_STATUSES.map((s) => (
        <option key={s} value={s}>
          {t(`status.${s}`)}
        </option>
      ))}
    </NativeSelect>
  );
}
