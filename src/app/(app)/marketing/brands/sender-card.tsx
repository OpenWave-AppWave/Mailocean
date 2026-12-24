"use client";

import { useFormatter, useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useState } from "react";
import type { AutoPause, MailStream } from "@/db/schema";
import { DnsSummary } from "@/app/(app)/domains/dns-summary";
import { RemoveDialog } from "@/app/(app)/integrations/remove-dialog";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { OwnPasswordField } from "@/components/own-password-field";
import { Replaceable } from "@/components/replaceable";
import { useToast } from "@/components/toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { DnsCheck } from "@/lib/domain-auth";
import { errorText as errorTextOf } from "@/lib/error-text";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { deleteReturnsAction, deleteSenderAction, resumeSenderAction, type ReturnsFormInput, type SenderFormInput } from "../actions";

export type SavedSender = { fromName: string; fromEmail: string; replyTo: string | null; host: string; port: number; username: string; perMinute: number; dailyLimit: number; status: string; statusDetail: string | null; domainId: string; dnsCheck: DnsCheck | null; autoPause: AutoPause | null; returnEmail: string | null; imapHost: string | null; imapPort: number | null; imapUsername: string | null; returnsError: string | null; returnsReadAt: Date | null };

/** "smtp_timeout" names the server's problem; other codes have a sentence of their own. */
function useSenderError() {
  const t = useTranslations();
  return (code: string) => {
    const reason = `mailboxes.connection.${code.replace(/^smtp_/, "")}`;
    return code.startsWith("smtp_") && t.has(reason) ? t("marketing.senders.failed", { reason: t(reason) }) : errorTextOf(t, code, "marketing");
  };
}

export function SenderCard({ brandId, stream, saved, chosenBy }: { brandId: string; stream: MailStream; saved: SavedSender | null; chosenBy: string | null }) {
  const t = useTranslations("marketing.senders");
  const errorText = useSenderError();
  const missing = saved && [saved.dnsCheck?.spf, saved.dnsCheck?.dkim, saved.dnsCheck?.dmarc].some((c) => c && c.status !== "ok" && c.status !== "unchecked");
  return (
    <section aria-labelledby={`sender-${stream}`} className="surface-panel grid content-start gap-4 p-5">
      <div className="grid gap-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 id={`sender-${stream}`} className="text-base font-medium">
            {t(`${stream}.title`)}
          </h3>
          <Badge variant={!saved ? "neutral" : saved.status === "ok" && !saved.autoPause ? "success" : "warning"}>{t(!saved ? "none" : saved.autoPause ? "paused" : saved.status === "ok" ? "ok" : "broken")}</Badge>
        </div>
        <p className="text-sm text-text-secondary">{t(`${stream}.help`)}</p>
      </div>
      {saved?.autoPause && <Paused brandId={brandId} stream={stream} pause={saved.autoPause} />}
      <Replaceable
        name={t(`${stream}.title`)}
        saved={saved !== null}
        attention={saved !== null && saved.status !== "ok"}
        summary={
          saved && (
            <div className="grid gap-3 text-sm [overflow-wrap:anywhere]">
              <div className="grid gap-1">
                <p className="font-medium">
                  {saved.fromName} &lt;{saved.fromEmail}&gt;
                </p>
                <p className="text-text-secondary">{t("server", { server: `${saved.host}:${saved.port}`, login: saved.username })}</p>
                <p className="text-text-secondary">{t("limits", { perMinute: saved.perMinute, daily: saved.dailyLimit })}</p>
                {saved.replyTo && <p className="text-text-secondary">{t("repliesTo", { email: saved.replyTo })}</p>}
                {chosenBy && <p className="text-xs text-muted-foreground">{t("chosenBy", { name: chosenBy })}</p>}
              </div>
              {saved.status !== "ok" && <p className="bg-warning/10 px-3 py-2 text-warning">{errorText(`smtp_${saved.statusDetail ?? "connection_failed"}`)}</p>}
              <div className="grid gap-1.5">
                <DnsSummary check={saved.dnsCheck} />
                <p className={missing ? "text-warning" : "text-text-secondary"}>
                  {t.rich(missing ? "dnsMissing" : "dnsLink", { link: (chunks: ReactNode) => <Link href={`/domains/${saved.domainId}`} className="text-foreground underline underline-offset-2">{chunks}</Link> })}
                </p>
              </div>
            </div>
          )
        }
        actions={<SenderActions brandId={brandId} stream={stream} />}
      >
        {({ done, cancel }) => <SenderForm brandId={brandId} stream={stream} saved={saved} done={done} cancel={cancel} />}
      </Replaceable>
      {saved && <Returns brandId={brandId} stream={stream} saved={saved} />}
    </section>
  );
}

/** Why the guard stopped the sender, and the way back. */
function Paused({ brandId, stream, pause }: { brandId: string; stream: MailStream; pause: AutoPause }) {
  const t = useTranslations("marketing.senders");
  const errorText = useSenderError();
  const router = useRouter();
  const toast = useToast();
  const [error, setError] = useState<string>();
  const [pending, start] = useLongTask();
  return (
    <div className="grid justify-items-start gap-3 bg-warning/10 px-3 py-2 text-sm text-warning">
      <p>{t(`pausedBy.${pause.reason}`, { sent: pause.sent, count: pause.bounced })}</p>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        pending={pending}
        onClick={() =>
          start(async () => {
            setError(undefined);
            const result = await resumeSenderAction(brandId, stream);
            router.refresh();
            if (!result.ok) return setError(errorText(result.error));
            toast({ title: t("resumed") });
          })
        }
      >
        {t("resume")}
      </Button>
      <FormMessage error={error} />
    </div>
  );
}

/** The mailbox bounces and complaints are read from; without one only refusals at sending time are known. */
function Returns({ brandId, stream, saved }: { brandId: string; stream: MailStream; saved: SavedSender }) {
  const t = useTranslations("marketing.senders");
  const format = useFormatter();
  const errorText = useSenderError();
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string>();
  const [removing, startRemove] = useLongTask();
  return (
    <div role="group" aria-labelledby={`returns-${stream}`} className="grid gap-3 border-t border-border pt-4 text-sm">
      <div className="grid gap-1">
        <h4 id={`returns-${stream}`} className="font-medium">
          {t("returns.title")}
        </h4>
        <p className="text-text-secondary [overflow-wrap:anywhere]">
          {saved.imapHost ? t("returns.saved", { email: saved.returnEmail ?? saved.fromEmail, server: `${saved.imapHost}:${saved.imapPort}`, login: saved.imapUsername ?? "" }) : t("returns.none")}
        </p>
        {saved.imapHost && <p className="text-text-secondary tabular-nums">{saved.returnsReadAt ? t("returns.readAt", { at: format.dateTime(saved.returnsReadAt, { dateStyle: "medium", timeStyle: "short" }) }) : t("returns.notReadYet")}</p>}
        {saved.returnsError && <p className="text-warning">{errorText(`smtp_${saved.returnsError}`)}</p>}
      </div>
      {open ? (
        <ReturnsForm brandId={brandId} stream={stream} saved={saved} close={() => setOpen(false)} />
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="secondary" size="sm" disabled={removing} onClick={() => setOpen(true)}>
            {t(saved.imapHost ? "returns.change" : "returns.add")}
          </Button>
          {saved.imapHost && (
            <RemoveDialog
              trigger={t("remove")}
              triggerLabel={t("returns.removeLabel")}
              title={t("returns.removeTitle")}
              body={t("returns.none")}
              confirm={t("returns.removeConfirm")}
              disabled={removing}
              onConfirm={() =>
                startRemove(async () => {
                  setError(undefined);
                  const result = await deleteReturnsAction(brandId, stream);
                  router.refresh();
                  if (!result.ok) return setError(errorText(result.error));
                  toast({ title: t("returns.removed") });
                })
              }
            />
          )}
          <FormMessage className="basis-full" error={error} />
        </div>
      )}
    </div>
  );
}

function ReturnsForm({ brandId, stream, saved, close }: { brandId: string; stream: MailStream; saved: SavedSender; close: () => void }) {
  const t = useTranslations("marketing.senders");
  const cancel = useTranslations("common")("cancel");
  const errorText = useSenderError();
  const router = useRouter();
  const toast = useToast();
  const initial: ReturnsFormInput = { returnEmail: saved.returnEmail ?? "", host: saved.imapHost ?? "", port: String(saved.imapPort ?? 993), username: saved.imapUsername ?? "", password: "" };
  const [values, setValues] = useState(initial);
  const [own, setOwn] = useState("");
  const [error, setError] = useState<string>();
  const [pending, start] = useLongTask();
  const set = (key: keyof ReturnsFormInput) => (e: { target: { value: string } }) => setValues({ ...values, [key]: e.target.value });
  const moved = (["host", "port", "username"] as const).some((key) => String(values[key]).trim() !== String(initial[key])) || !saved.imapHost;
  const field = (name: string) => `returns-${stream}-${name}`;
  return (
    <form
      method="post"
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          setError(undefined);
          const result = await runLong("saveReturns", brandId, stream, values, own);
          setOwn("");
          if (!result.ok) return setError("field" in result && t.has(`fields.${result.field}`) ? t("invalid", { field: t(`fields.${result.field}`) }) : errorText(result.error));
          close();
          toast({ title: t("returns.savedToast") });
          router.refresh();
        });
      }}
    >
      <Field id={field("email")} type="email" autoFocus label={t("fields.returnEmail")} help={t("returns.emailHelp", { email: saved.fromEmail })} maxLength={254} value={values.returnEmail} onChange={set("returnEmail")} />
      <div className="grid items-start gap-4 @md/main:grid-cols-[1fr_8rem]">
        <Field id={field("host")} label={t("returns.server")} required maxLength={253} value={values.host} onChange={set("host")} autoComplete="off" />
        <Field id={field("port")} type="number" inputMode="numeric" min={1} max={65535} label={t("fields.port")} required value={String(values.port)} onChange={set("port")} />
      </div>
      <Field id={field("login")} label={t("fields.username")} required maxLength={254} value={values.username} onChange={set("username")} autoComplete="off" />
      <Field id={field("password")} type="password" label={t("returns.password")} help={moved ? undefined : t("passwordKeep")} required={moved} maxLength={500} value={values.password} onChange={set("password")} autoComplete="new-password" />
      <OwnPasswordField id={field("own")} value={own} onChange={setOwn} />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" pending={pending}>
          {t("save")}
        </Button>
        <Button type="button" variant="ghost" disabled={pending} onClick={close}>
          {cancel}
        </Button>
      </div>
      <FormMessage error={error} />
    </form>
  );
}

function SenderActions({ brandId, stream }: { brandId: string; stream: MailStream }) {
  const t = useTranslations("marketing.senders");
  const errorText = useSenderError();
  const router = useRouter();
  const toast = useToast();
  const [error, setError] = useState<string>();
  const [testing, startTest] = useLongTask();
  const [removing, startRemove] = useLongTask();
  return (
    <>
      <Button
        type="button"
        variant="secondary"
        pending={testing}
        disabled={removing}
        aria-label={t("testFor", { sender: t(`${stream}.title`) })}
        onClick={() =>
          startTest(async () => {
            setError(undefined);
            const result = await runLong("testSender", brandId, stream);
            router.refresh();
            if (!result.ok) return setError(errorText(result.error));
            toast({ title: t("works") });
          })
        }
      >
        {t("test")}
      </Button>
      <RemoveDialog
        trigger={t("remove")}
        triggerLabel={t("removeFor", { sender: t(`${stream}.title`) })}
        title={t("removeTitle")}
        body={t(`${stream}.removeBody`)}
        confirm={t("removeConfirm")}
        disabled={testing || removing}
        onConfirm={() =>
          startRemove(async () => {
            setError(undefined);
            const result = await deleteSenderAction(brandId, stream);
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

function SenderForm({ brandId, stream, saved, done, cancel }: { brandId: string; stream: MailStream; saved: SavedSender | null; done: () => void; cancel: (disabled?: boolean) => ReactNode }) {
  const t = useTranslations("marketing.senders");
  const tm = useTranslations("mailboxes.fields");
  const errorText = useSenderError();
  const router = useRouter();
  const toast = useToast();
  const initial: SenderFormInput = { fromName: saved?.fromName ?? "", fromEmail: saved?.fromEmail ?? "", replyTo: saved?.replyTo ?? "", host: saved?.host ?? "", port: String(saved?.port ?? 587), username: saved?.username ?? "", password: "", perMinute: String(saved?.perMinute ?? 40), dailyLimit: String(saved?.dailyLimit ?? 2000) };
  const [values, setValues] = useState(initial);
  const [own, setOwn] = useState("");
  const [error, setError] = useState<string>();
  const [pending, start] = useLongTask();
  const set = (key: keyof SenderFormInput) => (e: { target: { value: string } }) => setValues({ ...values, [key]: e.target.value });
  const differs = (...keys: (keyof SenderFormInput)[]) => keys.some((key) => String(values[key]).trim().toLowerCase() !== String(initial[key]).toLowerCase());
  // The server decides the same from what is stored.
  const moved = !saved || differs("host", "port", "username");
  const raised = Number(values.perMinute) > Number(initial.perMinute) || Number(values.dailyLimit) > Number(initial.dailyLimit);
  const asks = moved || raised || differs("fromEmail", "replyTo");
  const field = (name: string) => `sender-${stream}-${name}`;

  return (
    <form
      method="post"
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          setError(undefined);
          const result = await runLong("saveSender", brandId, stream, values, asks ? own : "");
          setOwn("");
          if (!result.ok) return setError("field" in result && t.has(`fields.${result.field}`) ? t("invalid", { field: t(`fields.${result.field}`) }) : errorText(result.error));
          done();
          toast({ title: t("saved") });
          router.refresh();
        });
      }}
    >
      <Field id={field("name")} label={t("fields.fromName")} required maxLength={100} value={values.fromName} onChange={set("fromName")} />
      <Field id={field("email")} type="email" label={t("fields.fromEmail")} help={t("fromHelp")} required maxLength={254} value={values.fromEmail} onChange={set("fromEmail")} />
      <Field id={field("reply")} type="email" label={t("fields.replyTo")} help={t("replyHelp")} maxLength={254} value={values.replyTo} onChange={set("replyTo")} />
      <div className="grid items-start gap-4 @md/main:grid-cols-[1fr_8rem]">
        <Field id={field("host")} label={t("fields.host")} placeholder="smtp.postmarkapp.com" required maxLength={253} value={values.host} onChange={set("host")} autoComplete="off" />
        <Field id={field("port")} type="number" inputMode="numeric" min={1} max={65535} label={t("fields.port")} help={tm("smtpPortHelp")} required value={String(values.port)} onChange={set("port")} />
      </div>
      <Field id={field("login")} label={t("fields.username")} required maxLength={254} value={values.username} onChange={set("username")} autoComplete="off" />
      <Field id={field("password")} type="password" label={t("fields.password")} help={moved ? undefined : t("passwordKeep")} required={moved} maxLength={500} value={values.password} onChange={set("password")} autoComplete="new-password" />
      <div className="grid items-start gap-4 @md/main:grid-cols-2">
        <Field id={field("minute")} type="number" inputMode="numeric" min={1} max={600} label={t("fields.perMinute")} required value={String(values.perMinute)} onChange={set("perMinute")} />
        <Field id={field("daily")} type="number" inputMode="numeric" min={1} max={100000} label={t("fields.dailyLimit")} required value={String(values.dailyLimit)} onChange={set("dailyLimit")} />
      </div>
      <p className="text-xs text-muted-foreground">{t("limitsHelp")}</p>
      {asks && <OwnPasswordField id={field("own")} value={own} onChange={setOwn} />}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" pending={pending}>
          {t("save")}
        </Button>
        {cancel(pending)}
      </div>
      <FormMessage error={error} />
    </form>
  );
}
