"use client";

import { useErrorText } from "@/lib/error-text";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { type FormEvent, type ReactNode, useState } from "react";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { Replaceable } from "@/components/replaceable";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { confirmSmtpAction, type SmtpInput } from "./actions";
import { RemoveDialog } from "./remove-dialog";

type Saved = { host: string; port: number; username: string; fromEmail: string; fromName: string; trusted: boolean; readable: boolean } | null;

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

/** The SMTP server MailOcean sends its own mail through (password reset links, invites): what is saved, or the form. */
export function SmtpServer({ saved, changed }: { saved: Saved; changed: string | null }) {
  const t = useTranslations("integrations.smtp");
  return (
    <Replaceable
      name={t("title")}
      saved={saved !== null}
      attention={saved?.readable === false}
      summary={
        saved && (
          <div className="grid gap-3">
            <div className="grid gap-1 text-sm [overflow-wrap:anywhere]">
              <p className="font-medium">
                {saved.host}:{saved.port}
              </p>
              <p className="text-text-secondary">{t("summary", { login: saved.username, sender: `${saved.fromName} <${saved.fromEmail}>` })}</p>
              {changed && <p className="text-xs text-muted-foreground">{changed}</p>}
            </div>
            {!saved.readable && <p className="bg-warning/10 px-3 py-2 text-sm text-warning">{t("unreadable")}</p>}
          </div>
        )
      }
      actions={<SmtpActions test={saved?.trusted === true && saved.readable} />}
    >
      {({ done, cancel }) => <SmtpForm saved={saved} done={done} cancel={cancel} />}
    </Replaceable>
  );
}

/** A connection problem names its reason; anything else (rate limit, http_500) is a plain error code. */
function useConnectionText(key: "connection" | "test.failed") {
  const t = useTranslations();
  const errorText = useErrorText();
  return (code: string) => (t.has(`mailboxes.connection.${code}`) ? t(`integrations.smtp.${key}`, { reason: t(`mailboxes.connection.${code}`) }) : errorText(code));
}

function SmtpActions({ test }: { test: boolean }) {
  const t = useTranslations("integrations.smtp");
  const errorText = useErrorText();
  const testText = useConnectionText("test.failed");
  const router = useRouter();
  const toast = useToast();
  const [error, setError] = useState<string>();
  const [testing, startTest] = useLongTask();
  const [removing, startRemove] = useLongTask();
  return (
    <>
      {test && (
        <Button
          type="button"
          variant="secondary"
          pending={testing}
          disabled={removing}
          onClick={() =>
            startTest(async () => {
              setError(undefined);
              const result = await runLong("sendSmtpTest");
              if (!result.ok) return setError(testText(result.error));
              toast({ title: t("test.sent", { email: result.to }) });
            })
          }
        >
          {t("test.send")}
        </Button>
      )}
      <RemoveDialog
        trigger={t("remove")}
        triggerLabel={t("removeFor")}
        title={t("removeTitle")}
        body={t("removeBody")}
        confirm={t("removeConfirm")}
        disabled={testing || removing}
        onConfirm={() =>
          startRemove(async () => {
            setError(undefined);
            const result = await runLong("clearSmtp");
            router.refresh();
            if (!result.ok) return setError(errorText(result.error));
            toast({ title: t("removed") });
          })
        }
      />
      <FormMessage className="basis-full" error={error} />
    </>
  );
}

function SmtpForm({ saved, done, cancel }: { saved: Saved; done: () => void; cancel: (disabled?: boolean) => ReactNode }) {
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
  const [error, setError] = useState<string>();
  const errorText = useErrorText();
  const connectionText = useConnectionText("connection");
  const toast = useToast();
  const [pending, start] = useLongTask();
  // An empty password keeps the saved one, if there is one that can be read.
  const keeps = saved?.readable === true;
  const set = (key: keyof SmtpInput) => (e: { target: { value: string } }) => setValues({ ...values, [key]: e.target.value });

  return (
    <form
      method="post"
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          setError(undefined);
          const result = await runLong("saveSmtp", values, own);
          setOwn("");
          if (!result.ok) {
            if ("detail" in result) return setError(connectionText(String(result.detail)));
            if ("field" in result) return setError(t("integrations.smtp.invalid", { field: t(`integrations.smtp.fields.${result.field || "host"}`) }));
            return setError(errorText(result.error));
          }
          setValues({ ...values, password: "" });
          done();
          toast({ title: t("integrations.smtp.saved") });
          router.refresh();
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
          help={keeps ? t("integrations.smtp.passwordKeep") : undefined}
          required={!keeps}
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
        {cancel(pending)}
      </div>
      <FormMessage error={error} />
    </form>
  );
}
