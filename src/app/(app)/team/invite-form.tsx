"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useActionState } from "react";
import { CopyField } from "@/components/copy-field";
import { Field } from "@/components/field";
import { Button } from "@/components/ui/button";
import { createInviteAction } from "./actions";

export function InviteForm() {
  const t = useTranslations();
  const format = useFormatter();
  const [state, action, pending] = useActionState(createInviteAction, {});
  return (
    <div className="grid gap-4">
      <form action={action} className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <div className="flex-1">
          <Field id="invite-email" name="email" type="email" required maxLength={254} label={t("common.email")} error={state.error && t(`errors.${state.error}`)} />
        </div>
        <Button type="submit" disabled={pending}>
          {pending ? t("common.saving") : t("team.invite.submit")}
        </Button>
      </form>
      {state.link && state.expiresAt && (
        <div className="grid gap-2 rounded-lg bg-muted p-4" role="status">
          <p className="text-sm font-medium">{t("team.invite.created", { email: state.email ?? "" })}</p>
          <CopyField value={state.link} label={t("team.invite.created", { email: state.email ?? "" })} />
          <p className="text-xs text-muted-foreground">
            {t("team.invite.shownOnce", { date: format.dateTime(new Date(state.expiresAt), { dateStyle: "medium", timeStyle: "short" }) })}
          </p>
        </div>
      )}
    </div>
  );
}
