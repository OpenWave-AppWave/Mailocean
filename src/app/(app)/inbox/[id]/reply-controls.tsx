"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { FormMessage } from "@/components/form-message";
import { NativeSelect } from "@/components/native-select";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { LEAD_STATUSES, REPLY_CATEGORIES } from "@/db/schema";
import { setStageAction } from "../../crm/actions";
import { setCategoryAction, setHandledAction } from "../actions";

export function ReplyControls(props: {
  replyId: string;
  kind: string;
  category: string;
  handled: boolean;
  contactId: string;
  leadStatus: string;
  /** AI said unsubscribe for a sender we could not verify: nothing was blocked yet. */
  blockable: boolean;
}) {
  const t = useTranslations("inbox");
  const tCrm = useTranslations("crm");
  const router = useRouter();
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  const run = (action: () => Promise<{ ok: boolean }>) =>
    startTransition(async () => {
      setError(undefined);
      const result = await action();
      if (!result.ok) return setError(t("error"));
      router.refresh();
    });
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-end gap-3">
        {props.kind === "reply" && (
          <div className="grid gap-1.5">
            <Label htmlFor="reply-category">{t("category")}</Label>
            <NativeSelect id="reply-category" value={props.category} disabled={pending} onChange={(e) => run(() => setCategoryAction(props.replyId, e.target.value))}>
              {!props.category && <option value="">{t("categories.unclassified")}</option>}
              {REPLY_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {t(`categories.${c}`)}
                </option>
              ))}
            </NativeSelect>
          </div>
        )}
        <div className="grid gap-1.5">
          <Label htmlFor="lead-status">{t("leadStatus")}</Label>
          <NativeSelect id="lead-status" value={props.leadStatus} disabled={pending} onChange={(e) => run(() => setStageAction(props.contactId, e.target.value))}>
            <option value="">{tCrm("none")}</option>
            {LEAD_STATUSES.map((s) => (
              <option key={s} value={s}>
                {tCrm(`stages.${s}`)}
              </option>
            ))}
          </NativeSelect>
        </div>
        <Button variant={props.handled ? "secondary" : "default"} disabled={pending} onClick={() => run(() => setHandledAction(props.replyId, !props.handled))}>
          {props.handled ? t("markUnhandled") : t("markHandled")}
        </Button>
      </div>
      {props.blockable && (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <span className="text-text-secondary">{t("notBlocked")}</span>
          <Button variant="outline" size="sm" disabled={pending} onClick={() => run(() => setCategoryAction(props.replyId, "unsubscribe"))}>
            {t("block")}
          </Button>
        </div>
      )}
      {error && <FormMessage error={error} />}
    </div>
  );
}
