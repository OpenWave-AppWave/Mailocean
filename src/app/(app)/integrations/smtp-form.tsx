"use client";

import { useErrorText } from "@/lib/error-text";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { Field } from "@/components/field";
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
import { confirmSmtpAction, type SmtpInput } from "./actions";

type Saved = { host: string; port: number; username: string; fromEmail: string; fromName: string } | null;

/** Shown while nobody answers for the server: the one who did lost access or changed their password. */
export function SmtpConfirm({ host, seen }: { host: string; seen: string }) {
  const t = useTranslations("integrations.smtp");
  const errorText = useErrorText();
  const router = useRouter();
  const [own, setOwn] = useState("");
  const [error, setError] = useState<string>();
  const [pending, start] = useLongTask();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    start(async () => {
      setError(undefined);
      const result = await confirmSmtpAction(own, seen);
      setOwn("");
      router.refresh();
      if (!result.ok) setError(errorText(result.error));
    });
  };
  return (
    <form method="post" onSubmit={submit} className="grid gap-4">
      <p className="max-w-prose text-sm">{t("confirm.why", { host })}</p>
      <div className="grid items-end gap-4 sm:grid-cols-2">
        <Field id="smtp-confirm-password" type="password" label={t("ownPassword")} required maxLength={1024} value={own} onChange={(e) => setOwn(e.target.value)} autoComplete="current-password" />
        <Button type="submit" pending={pending} className="justify-self-start">
          {t("confirm.submit")}
        </Button>
      </div>
      <FormMessage error={error} />
    </form>
  );
}

/** The SMTP server MailOcean sends its own mail through (password reset links, invites). */
export function SmtpForm({ saved, trusted }: { saved: Saved; trusted: boolean }) {
  const t = useTranslations();
  const router = useRouter();
  const [values, setValues] = useState<SmtpInput>({
    host: saved?.host ?? "",
    port: String(saved?.port ?? 587),
    username: saved?.username ?? "",
    password: "",
    fromEmail: saved?.fromEmail ?? "",
    fromName: saved?.fromName ?? "MailOcean",
  });
  const [own, setOwn] = useState("");
  const [message, setMessage] = useState<{ error?: string; success?: string }>({});
  const errorText = useErrorText();
  // A connection problem names its reason; anything else (rate limit, http_500) is a plain error code.
  const connectionText = (code: string) => (t.has(`mailboxes.connection.${code}`) ? t("integrations.smtp.connection", { reason: t(`mailboxes.connection.${code}`) }) : errorText(code));
  const [pending, startTransition] = useLongTask();
  const set = (key: keyof SmtpInput) => (e: { target: { value: string } }) => setValues({ ...values, [key]: e.target.value });
  const run = (work: () => Promise<{ error?: string; success?: string }>) =>
    startTransition(async () => {
      setMessage({});
      setMessage(await work());
    });

  return (
    <form
      method="post"
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        run(async () => {
          const result = await runLong("saveSmtp", values, own);
          setOwn("");
          if (result.ok) {
            setValues({ ...values, password: "" });
            router.refresh();
            return { success: t("integrations.smtp.saved") };
          }
          if ("detail" in result) return { error: connectionText(String(result.detail)) };
          if ("field" in result) return { error: t("integrations.smtp.invalid", { field: t(`integrations.smtp.fields.${result.field || "host"}`) }) };
          return { error: errorText(result.error) };
        });
      }}
    >
      <div className="grid items-start gap-4 sm:grid-cols-[1fr_12rem]">
        <Field id="smtp-host" label={t("integrations.smtp.fields.host")} placeholder="smtp.postmarkapp.com" required maxLength={253} value={values.host} onChange={set("host")} autoComplete="off" />
        <Field id="smtp-port" type="number" inputMode="numeric" min={1} max={65535} label={t("integrations.smtp.fields.port")} help={t("mailboxes.fields.smtpPortHelp")} required value={String(values.port)} onChange={set("port")} />
      </div>
      <div className="grid items-start gap-4 sm:grid-cols-2">
        <Field id="smtp-username" label={t("integrations.smtp.fields.username")} required maxLength={254} value={values.username} onChange={set("username")} autoComplete="off" />
        <Field
          id="smtp-password"
          type="password"
          label={t("integrations.smtp.fields.password")}
          help={saved ? t("integrations.smtp.passwordKeep") : undefined}
          required={!saved}
          maxLength={500}
          value={values.password}
          onChange={set("password")}
          autoComplete="new-password"
        />
        <Field id="smtp-from-email" type="email" label={t("integrations.smtp.fields.fromEmail")} help={t("integrations.smtp.fromHelp")} required maxLength={254} value={values.fromEmail} onChange={set("fromEmail")} />
        <Field id="smtp-from-name" label={t("integrations.smtp.fields.fromName")} required maxLength={100} value={values.fromName} onChange={set("fromName")} />
        <Field id="smtp-own-password" type="password" label={t("integrations.smtp.ownPassword")} help={t("integrations.smtp.ownPasswordHelp")} required maxLength={1024} value={own} onChange={(e) => setOwn(e.target.value)} autoComplete="current-password" />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" pending={pending}>
          {t("integrations.smtp.save")}
        </Button>
        {saved && (
          <>
            {trusted && (
              <Button
                type="button"
                variant="secondary"
                disabled={pending}
                onClick={() =>
                  run(async () => {
                    const result = await runLong("sendSmtpTest");
                    if (result.ok) return { success: t("integrations.smtp.test.sent", { email: result.to }) };
                    return { error: connectionText(result.error) };
                  })
                }
              >
                {t("integrations.smtp.test.send")}
              </Button>
            )}
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button type="button" variant="ghost" className="text-destructive" disabled={pending}>
                  {t("integrations.smtp.remove")}
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>{t("integrations.smtp.removeTitle")}</AlertDialogTitle>
                  <AlertDialogDescription>{t("integrations.smtp.removeBody")}</AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
                  <AlertDialogAction
                    variant="destructive"
                    onClick={() =>
                      run(async () => {
                        const result = await runLong("clearSmtp");
                        router.refresh();
                        return result.ok ? { success: t("integrations.smtp.removed") } : { error: errorText(result.error) };
                      })
                    }
                  >
                    {t("integrations.smtp.removeConfirm")}
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </>
        )}
      </div>
      <FormMessage error={message.error} success={message.success} />
    </form>
  );
}
