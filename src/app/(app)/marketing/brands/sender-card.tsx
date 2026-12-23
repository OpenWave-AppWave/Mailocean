"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useState } from "react";
import type { MailStream } from "@/db/schema";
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
import { deleteSenderAction, type SenderFormInput } from "../actions";

export type SavedSender = { fromName: string; fromEmail: string; replyTo: string | null; host: string; port: number; username: string; perMinute: number; dailyLimit: number; status: string; statusDetail: string | null; domainId: string; dnsCheck: DnsCheck | null };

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
          <Badge variant={!saved ? "neutral" : saved.status === "ok" ? "success" : "warning"}>{!saved ? t("none") : saved.status === "ok" ? t("ok") : t("broken")}</Badge>
        </div>
        <p className="text-sm text-text-secondary">{t(`${stream}.help`)}</p>
      </div>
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
    </section>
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
  const asks = moved || differs("fromEmail", "replyTo");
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
