"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { startTransition as startUndo, useOptimistic, useState, useTransition } from "react";
import { FormMessage } from "@/components/form-message";
import { NativeSelect } from "@/components/native-select";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { LEAD_STATUSES, REPLY_CATEGORIES } from "@/db/schema";
import { setStageAction } from "../../crm/actions";
import { confirmFromJunkAction, setCategoryAction, setHandledAction } from "../actions";

export function ReplyControls(props: {
  replyId: string;
  kind: string;
  category: string;
  handled: boolean;
  contactId: string;
  leadStatus: string;
  /** In Hydrophone, which decides the stage. */
  managed: boolean;
  /** AI said unsubscribe for a sender we could not verify: nothing was blocked yet. */
  blockable: boolean;
}) {
  const t = useTranslations("inbox");
  const tCrm = useTranslations("crm");
  const router = useRouter();
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  const run = (action: () => Promise<{ ok: boolean; error?: string }>) =>
    startTransition(async () => {
      setError(undefined);
      const result = await action();
      if (!result.ok) return setError(result.error === "managed_elsewhere" ? tCrm("errors.managed_elsewhere") : t("error"));
      router.refresh();
    });
  // Handled flips at once and rolls back when the server refuses; its own transition keeps the selects usable.
  const toast = useToast();
  const [handled, setHandled] = useOptimistic(props.handled);
  const [, startHandled] = useTransition();
  const save = async (replyId: string, to: boolean) => {
    const result = await setHandledAction(replyId, to);
    if (!result.ok) toast({ variant: "error", title: t("error") });
    return result.ok;
  };
  const toggleHandled = () => {
    const to = !handled;
    const replyId = props.replyId;
    startHandled(async () => {
      setHandled(to);
      if (!(await save(replyId, to))) return;
      // Undo targets this reply even after j/k opened another one.
      toast({
        title: t(to ? "handledToast" : "unhandledToast"),
        undo: () =>
          startUndo(async () => {
            if (await save(replyId, !to)) router.refresh();
          }),
      });
      router.refresh();
    });
  };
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
          <NativeSelect id="lead-status" value={props.leadStatus} disabled={pending || props.managed} onChange={(e) => run(() => setStageAction(props.contactId, e.target.value))}>
            <option value="">{tCrm("none")}</option>
            {LEAD_STATUSES.map((s) => (
              <option key={s} value={s}>
                {tCrm(`stages.${s}`)}
              </option>
            ))}
          </NativeSelect>
        </div>
        <Button variant={handled ? "secondary" : "default"} data-shortcut="handled" aria-keyshortcuts="e" onClick={toggleHandled}>
          {handled ? t("markUnhandled") : t("markHandled")}
        </Button>
      </div>
      {props.kind === "junk" && (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <span className="text-text-secondary">{t("junkNote")}</span>
          <Button variant="outline" size="sm" disabled={pending} onClick={() =>
              run(async () => {
                const result = await confirmFromJunkAction(props.replyId);
                // The button goes away with the mark.
                if (result.ok) document.getElementById("main")?.focus({ preventScroll: true });
                return result;
              })
            }>
            {t("notJunk")}
          </Button>
        </div>
      )}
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
