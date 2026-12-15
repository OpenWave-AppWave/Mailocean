"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { type FormEvent, useState, useTransition } from "react";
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
import { deleteMailboxAction, setMailboxPausedAction, updateMailboxAction } from "../actions";
import { errorText } from "../error-text";
import { SettingsFields, type SettingsValues } from "../settings-fields";

export function EditMailboxForm({ id, cap, initial, connection = true }: { id: string; cap: number; initial: SettingsValues & { password: string }; connection?: boolean }) {
  const t = useTranslations();
  const [values, setValues] = useState(initial);
  const [message, setMessage] = useState<{ error?: string; success?: string }>({});
  const [pending, setPending] = useState(false);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setMessage({});
    const result = await updateMailboxAction(id, values);
    setPending(false);
    if (!result.ok) return setMessage({ error: errorText(t, result.error) });
    setValues({ ...values, password: "" });
    setMessage({ success: t("mailboxes.detail.saved") });
  }

  return (
    <form onSubmit={save} className="grid gap-5">
      <SettingsFields
        values={values}
        onChange={(name, value) => setValues({ ...values, [name]: value })}
        cap={cap}
        passwordLabel={t("mailboxes.fields.passwordKeep")}
        passwordRequired={false}
        connection={connection}
      />
      <div className="flex flex-wrap items-center gap-3">
        <Button pending={pending} type="submit">
          {pending ? t("common.saving") : t("common.save")}
        </Button>
        <FormMessage error={message.error} success={message.success} />
      </div>
    </form>
  );
}

export function MailboxControls({ id, email, paused }: { id: string; email: string; paused: boolean }) {
  const t = useTranslations();
  const router = useRouter();
  const [message, setMessage] = useState<{ error?: string; success?: string }>({});
  const [pending, startTransition] = useTransition();
  const run = (action: () => Promise<{ ok: boolean; error?: string }>, success?: string, after?: () => void) =>
    startTransition(async () => {
      setMessage({});
      const result = await action();
      if (!result.ok) return setMessage({ error: errorText(t, result.error ?? "generic") });
      if (success) setMessage({ success });
      after?.();
    });
  // The test takes up to 20 s: its own state and a route handler, so pausing or leaving the page stays possible.
  const [testing, setTesting] = useState(false);
  const test = async () => {
    setTesting(true);
    setMessage({});
    const result: { ok: boolean; error?: string } = await fetch(`/api/mailboxes/${id}/test`, { method: "POST" })
      .then((r) => r.json())
      .catch(() => ({ ok: false, error: "generic" }));
    setTesting(false);
    setMessage(result.ok ? { success: t("mailboxes.detail.tested") } : { error: errorText(t, result.error ?? "generic") });
    router.refresh();
  };

  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap gap-2">
        <Button pending={testing} variant="secondary" onClick={test}>
          {testing ? t("mailboxes.detail.testing") : t("mailboxes.detail.test")}
        </Button>
        <Button variant="secondary" disabled={pending} onClick={() => run(() => setMailboxPausedAction(id, !paused))}>
          {paused ? t("mailboxes.detail.resume") : t("mailboxes.detail.pause")}
        </Button>
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button variant="ghost" className="text-destructive" disabled={pending}>
              {t("mailboxes.detail.delete")}
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t("mailboxes.detail.deleteTitle", { email })}</AlertDialogTitle>
              <AlertDialogDescription>{t("mailboxes.detail.deleteBody")}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
              <AlertDialogAction variant="destructive" onClick={() => run(() => deleteMailboxAction(id), undefined, () => router.push("/mailboxes"))}>
                {t("mailboxes.detail.delete")}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
      <FormMessage error={message.error} success={message.success} />
    </div>
  );
}
