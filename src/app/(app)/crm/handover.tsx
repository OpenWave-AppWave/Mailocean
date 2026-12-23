"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useState, useTransition } from "react";
import { FormMessage } from "@/components/form-message";
import { NativeSelect } from "@/components/native-select";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import type { HandoverState, HandoverWindow, Target } from "@/lib/connect/handover";
import { fromMinor } from "@/lib/ocean/contract";
import { useErrorText } from "@/lib/error-text";
import { runLong } from "@/lib/run-long";
import { retryHandoverAction, sendLeadsAction } from "./actions";

/** Where a lead stands with Hydrophone, and the way to send it there. Shown only while Hydrophone is connected. */
export function Handover({ contactId, name, replyId, handover }: { contactId: string; name: string; replyId?: string; handover: HandoverState }) {
  const t = useTranslations("handover");
  const errorText = useErrorText("handover");
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const { state, url, error, managed, deal, gone } = handover;
  const format = useFormatter();
  const money = (minor: number, currency: string) => format.number(Number(fromMinor(minor, currency) ?? 0), { style: "currency", currency });

  // It takes a second or two: look a few times, then the page tells on the next visit.
  useEffect(() => {
    if (state !== "sending") return;
    let looks = 0;
    const timer = setInterval(() => {
      if (++looks >= 10) clearInterval(timer);
      router.refresh();
    }, 2_000);
    return () => clearInterval(timer);
  }, [state, router]);

  const link = url && (
    <a href={url} target="_blank" rel="noreferrer" className="font-medium underline decoration-text-decor underline-offset-4 hover:decoration-current">
      {t("open")}
    </a>
  );
  return (
    <div className="grid gap-2 text-sm">
      <div role="status" className="grid gap-1 empty:hidden">
        {state === "sending" && <p className="text-text-secondary">{t("sending")}</p>}
        {state === "sent" && (
          <p>
            {deal ? t("deal", { stage: deal.stage.name, state: deal.state }) : t("sent")}
            {deal?.amountMinor != null && deal.currency && ` ${money(deal.amountMinor, deal.currency)}.`} {link}
          </p>
        )}
        {state === "none" && gone && <p className="text-text-secondary">{t("dealGone")}</p>}
        {state === "failed" && (
          <p className="text-destructive">
            {t("failed", { error: errorText(error ?? "internal") })} {link}
          </p>
        )}
      </div>
      {managed && <p className="text-text-secondary">{t("managed")}</p>}
      <div className="flex flex-wrap gap-2">
        {state === "failed" && (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            pending={pending}
            onClick={() =>
              start(async () => {
                const result = await retryHandoverAction(contactId);
                if (!result.ok) toast({ title: errorText(result.error), variant: "error" });
              })
            }
          >
            {t("retry")}
          </Button>
        )}
        {(state === "none" || state === "failed" || (state === "sent" && replyId)) && (
          <SendSheet leads={[{ contactId, replyId }]} title={t("title", { name })}>
            <Button type="button" size="sm" variant="secondary">
              {t(state === "sent" ? "sendReply" : "send")}
            </Button>
          </SendSheet>
        )}
      </div>
    </div>
  );
}

/** Several leads of the board under one confirmation. */
export function HandoverMany({ leads, max }: { leads: { id: string; name: string; company: string | null }[]; max: number }) {
  const t = useTranslations("handover");
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [ready, setReady] = useState(false);
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setPicked([]);
        setReady(false);
      }}
    >
      <SheetTrigger asChild>
        <Button type="button" size="sm" variant="secondary">
          {t("sendMany")}
        </Button>
      </SheetTrigger>
      <SheetContent className="w-full sm:max-w-xl">
        {ready ? (
          <Window leads={picked.map((contactId) => ({ contactId }))} title={t("titleMany")} onSent={() => setOpen(false)} />
        ) : (
          <>
            <SheetHeader className="pr-12">
              <SheetTitle>{t("titleMany")}</SheetTitle>
              <SheetDescription>{t("pick", { max })}</SheetDescription>
            </SheetHeader>
            <ul className="grid min-h-0 flex-1 content-start overflow-y-auto px-4">
              {leads.map((l) => (
                <li key={l.id}>
                  <label className="flex min-h-9 items-center gap-2 py-1 text-sm pointer-coarse:min-h-11">
                    <Checkbox
                      checked={picked.includes(l.id)}
                      disabled={!picked.includes(l.id) && picked.length >= max}
                      onChange={(e) => setPicked((now) => (e.target.checked ? [...now, l.id] : now.filter((x) => x !== l.id)))}
                    />
                    <span className="min-w-0 truncate">{[l.name, l.company].filter(Boolean).join(", ")}</span>
                  </label>
                </li>
              ))}
            </ul>
            <SheetFooter>
              <Button type="button" disabled={picked.length === 0} onClick={() => setReady(true)}>
                {t("next", { count: picked.length })}
              </Button>
            </SheetFooter>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

function SendSheet({ leads, title, children }: { leads: { contactId: string; replyId?: string }[]; title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>{children}</SheetTrigger>
      <SheetContent className="w-full sm:max-w-xl">
        <Window leads={leads} title={title} onSent={() => setOpen(false)} />
      </SheetContent>
    </Sheet>
  );
}

/** What leaves and where it lands; nothing is sent before the button. */
function Window({ leads, title, onSent }: { leads: { contactId: string; replyId?: string }[]; title: string; onSent: () => void }) {
  const t = useTranslations("handover");
  const errorText = useErrorText("handover");
  const toast = useToast();
  const [data, setData] = useState<HandoverWindow | null>(null);
  const [target, setTarget] = useState<Target | null>(null);
  const [withReply, setWithReply] = useState(true);
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  // Asked once, when the window opens.
  const [asked] = useState(leads);
  useEffect(() => {
    let gone = false;
    void runLong("handoverWindow", asked).then((result) => {
      if (gone) return;
      if (!result.ok) return setError(result.error);
      setData(result);
      setTarget(result.target);
    });
    return () => {
      gone = true;
    };
  }, [asked]);
  const replies = data?.leads.some((l) => l.content.email) ?? false;

  return (
    <>
      <SheetHeader className="pr-12">
        <SheetTitle className="[overflow-wrap:anywhere]">{title}</SheetTitle>
        <SheetDescription>{t("intro")}</SheetDescription>
      </SheetHeader>
      <div className="grid min-h-0 flex-1 content-start gap-5 overflow-y-auto px-4 text-sm" aria-busy={!data && !error}>
        {!data && !error && <p role="status">{t("loading")}</p>}
        {data && (
          <>
            {target ? <TargetFields id="handover" pipelines={data.pipelines} members={data.members} value={target} onChange={setTarget} /> : <p className="text-destructive">{t("noPipeline")}</p>}
            {replies && (
              <label className="flex min-h-8 items-center gap-2 pointer-coarse:min-h-11">
                <Checkbox checked={withReply} onChange={(e) => setWithReply(e.target.checked)} />
                {t("withReply")}
              </label>
            )}
            {data.gone > 0 && <p className="text-text-secondary">{t("gone", { count: data.gone })}</p>}
            <ul className="grid gap-4">
              {data.leads.map((l) => (
                <li key={l.contactId}>
                  <Preview content={l.content} blocked={l.blocked} withReply={withReply} />
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
      <SheetFooter>
        <FormMessage error={error && errorText(error)} />
        {data && data.leads.length > 0 && target && (
          <Button
            type="button"
            pending={pending}
            onClick={() =>
              start(async () => {
                setError(undefined);
                const result = await sendLeadsAction(
                  data.connectionId,
                  data.leads.map(({ contactId, replyId, seen, seenAlone }) => ({ contactId, replyId: withReply ? replyId : null, seen: withReply ? seen : seenAlone })),
                  target,
                );
                if (!result.ok) return setError(result.error);
                toast({ title: t("queued", { count: result.count }) });
                onSent();
              })
            }
          >
            {t("confirm", { count: data.leads.length })}
          </Button>
        )}
      </SheetFooter>
    </>
  );
}

function Preview({ content, blocked, withReply }: Pick<HandoverWindow["leads"][number], "content" | "blocked"> & { withReply: boolean }) {
  const t = useTranslations("handover");
  const format = useFormatter();
  const { person, deal, email } = content;
  const rows = [
    ["name", person.name],
    ["email", person.email],
    ["phone", person.phone],
    ["company", person.company],
    ["jobTitle", person.title],
    ["deal", deal.title],
    ["amount", deal.amountMinor === null ? null : format.number(deal.amountMinor / 100, { style: "currency", currency: "PLN", maximumFractionDigits: 0 })],
  ] as const;
  return (
    <div className="grid gap-3 border border-border p-3">
      {blocked && <p className="text-warning">{t("blocked")}</p>}
      <dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-3 gap-y-1">
        {rows.map(([key, value]) =>
          value === null ? null : (
            <div key={key} className="contents">
              <dt className="text-text-secondary">{t(`fields.${key}`)}</dt>
              <dd className="[overflow-wrap:anywhere]">{value}</dd>
            </div>
          ),
        )}
      </dl>
      {email && withReply && (
        <details>
          <summary className="cursor-pointer font-medium">{t("reply", { from: email.from, at: format.dateTime(new Date(email.receivedAt), { dateStyle: "medium", timeStyle: "short" }) })}</summary>
          {!email.verified && <p className="mt-2 text-warning">{t("unverified")}</p>}
          {email.truncated && <p className="mt-2 text-text-secondary">{t("truncated")}</p>}
          <p className="mt-2 font-medium [overflow-wrap:anywhere]">{email.subject}</p>
          <p className="mt-1 whitespace-pre-wrap [overflow-wrap:anywhere]">{email.body}</p>
        </details>
      )}
    </div>
  );
}

/** Pipeline, stage and owner in Hydrophone; also the default place on the connection's card. */
export function TargetFields({ id, pipelines, members, value, onChange }: { id: string; pipelines: HandoverWindow["pipelines"]; members: HandoverWindow["members"]; value: Target; onChange: (value: Target) => void }) {
  const t = useTranslations("handover");
  const stages = pipelines.find((p) => p.id === value.pipelineId)?.stages ?? [];
  const options = (list: { id: string; name: string }[]) =>
    list.map((o) => (
      <option key={o.id} value={o.id}>
        {o.name}
      </option>
    ));
  return (
    <div className="grid gap-4 sm:grid-cols-3">
      <div className="grid gap-1.5">
        <Label htmlFor={`${id}-pipeline`}>{t("pipeline")}</Label>
        <NativeSelect
          id={`${id}-pipeline`}
          value={value.pipelineId}
          onChange={(e) => onChange({ ...value, pipelineId: e.target.value, stageId: pipelines.find((p) => p.id === e.target.value)?.stages[0]?.id ?? "" })}
        >
          {options(pipelines.filter((p) => p.stages.length))}
        </NativeSelect>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={`${id}-stage`}>{t("stage")}</Label>
        <NativeSelect id={`${id}-stage`} value={value.stageId} onChange={(e) => onChange({ ...value, stageId: e.target.value })}>
          {options(stages)}
        </NativeSelect>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={`${id}-owner`}>{t("owner")}</Label>
        <NativeSelect id={`${id}-owner`} value={value.ownerId ?? ""} onChange={(e) => onChange({ ...value, ownerId: e.target.value || null })}>
          <option value="">{t("noOwner")}</option>
          {options(members)}
        </NativeSelect>
      </div>
    </div>
  );
}
