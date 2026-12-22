"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { useErrorText } from "@/lib/error-text";
import { useActionState } from "react";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { Button } from "@/components/ui/button";
import { changePasswordAction, updateProfileAction } from "./actions";

export function ProfileForm({ name, email }: { name: string; email: string }) {
  const t = useTranslations();
  const errorText = useErrorText();
  const [state, action, pending] = useActionState(updateProfileAction, {});
  return (
    <form action={action} className="grid max-w-md gap-4">
      <Field id="account-email" type="email" value={email} readOnly label={t("common.email")} />
      <Field id="account-name" name="name" defaultValue={name} required maxLength={100} autoComplete="name" label={t("common.name")} error={state.error && errorText(state.error)} />
      <div className="flex items-center gap-3">
        <Button pending={pending} type="submit">
          {pending ? t("common.saving") : t("common.save")}
        </Button>
        <FormMessage success={state.ok ? t("account.saved") : null} />
      </div>
    </form>
  );
}

/** `keys`, `assistants`: the member's working API keys and connected AI assistants, which a password change does not stop. */
export function PasswordForm({ keys, assistants, mailWaits }: { keys: number; assistants: number; /** The mail server this member answered for stopped with the old password. */ mailWaits: boolean }) {
  const t = useTranslations();
  const errorText = useErrorText();
  const [state, action, pending] = useActionState(changePasswordAction, {});
  return (
    <form action={action} className="grid max-w-md gap-4">
      <Field id="current-password" name="currentPassword" type="password" autoComplete="current-password" required maxLength={128} label={t("account.currentPassword")} />
      <Field id="new-password" name="newPassword" type="password" autoComplete="new-password" required minLength={12} maxLength={128} label={t("account.newPassword")} help={t("account.passwordHelp")} />
      <Field id="repeat-password" name="repeatPassword" type="password" autoComplete="new-password" required maxLength={128} label={t("account.repeatPassword")} />
      {keys + assistants > 0 && (
        <p className="text-sm text-text-secondary">
          {t.rich("account.workingKeys", {
            keys,
            assistants,
            link: (chunks) => (
              <Link href="/integrations#api" className="text-foreground underline decoration-text-decor underline-offset-4 hover:decoration-current">
                {chunks}
              </Link>
            ),
          })}
        </p>
      )}
      {state.error && <FormMessage error={errorText(state.error)} />}
      <div className="flex items-center gap-3">
        <Button pending={pending} type="submit">
          {pending ? t("common.saving") : t("account.changePassword")}
        </Button>
        <FormMessage success={state.ok ? t("account.passwordChanged") : null} />
      </div>
      {mailWaits && (
        <p role="status" className="text-sm">
          {t.rich("account.mailWaits", {
            link: (chunks) => (
              <Link href="/integrations#mail" className="text-foreground underline decoration-text-decor underline-offset-4 hover:decoration-current">
                {chunks}
              </Link>
            ),
          })}
        </p>
      )}
    </form>
  );
}
