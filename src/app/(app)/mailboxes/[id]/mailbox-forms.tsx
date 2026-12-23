"use client";

import { runLong } from "@/lib/run-long";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { type FormEvent, startTransition as startUndo, useOptimistic, useState, useTransition } from "react";
import { FormMessage } from "@/components/form-message";
import { OwnPasswordField } from "@/components/own-password-field";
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
import { deleteMailboxAction, setMailboxPausedAction } from "../actions";
import { errorText } from "../error-text";
import { SettingsFields, type SettingsValues } from "../settings-fields";

export function EditMailboxForm({ id, cap, initial, connection = true }: { id: string; cap: number; initial: SettingsValues & { password: string }; connection?: boolean }) {
  const t = useTranslations();
  const router = useRouter();
  const [values, setValues] = useState(initial);
  const [own, setOwn] = useState("");
  // Another server or login would get the mail from now on; the answer says so too.
  const moved = (["username", "smtpHost", "smtpPort", "imapHost", "imapPort"] as const).some((key) => values[key] !== initial[key]);
  const [message, setMessage] = useState<{ error?: string; success?: string }>({});
  const [pending, setPending] = useState(false);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setMessage({});
    const result = await runLong("updateMailbox", id, values, moved ? own : "");
    setOwn("");
    setPending(false);
    if (!result.ok) return setMessage({ error: errorText(t, result.error) });
    setValues({ ...values, password: "" });
    setMessage({ success: t("mailboxes.detail.saved") });
    router.refresh();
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
      {moved && <OwnPasswordField id="mailbox-own-password" value={own} onChange={setOwn} />}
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
  // Pause and resume show at once and roll back when the server refuses; a toast confirms with Undo.
  const toast = useToast();
  const [shownPaused, setShownPaused] = useOptimistic(paused);
  const [, startPause] = useTransition();
  const savePaused = async (to: boolean) => {
    const result = await setMailboxPausedAction(id, to);
    if (!result.ok) toast({ variant: "error", title: errorText(t, result.error ?? "generic") });
    return result.ok;
  };
  const togglePaused = () => {
    const to = !shownPaused;
    startPause(async () => {
      setShownPaused(to);
      if (!(await savePaused(to))) return;
      toast({
        title: t(to ? "mailboxes.detail.pausedToast" : "mailboxes.detail.resumedToast", { email }),
        undo: () =>
          startUndo(async () => {
            if (await savePaused(!to)) router.refresh();
          }),
      });
      router.refresh();
    });
  };
  // The test takes up to 20 s: its own state, so pausing or leaving the page stays possible.
  const [testing, setTesting] = useState(false);
  const test = async () => {
    setTesting(true);
    setMessage({});
    const result: { ok: boolean; error?: string } = await runLong("testMailbox", id).catch(() => ({ ok: false, error: "generic" }));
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
        <Button variant="secondary" disabled={pending} onClick={togglePaused}>
          {shownPaused ? t("mailboxes.detail.resume") : t("mailboxes.detail.pause")}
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
