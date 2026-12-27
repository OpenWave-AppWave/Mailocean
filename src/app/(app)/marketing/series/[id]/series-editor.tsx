"use client";

import { useFormatter, useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { RemoveDialog } from "@/app/(app)/integrations/remove-dialog";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { OwnPasswordField } from "@/components/own-password-field";
import { useToast } from "@/components/toast";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import type { SERIES_STATUSES } from "@/db/schema";
import { useErrorText } from "@/lib/error-text";
import type { newsletterResults } from "@/lib/mailing/newsletters";
import { Missing } from "../../newsletters/[id]/start-panel";
import { addMessageAction, deleteSeriesAction, pauseSeriesAction, removeMessageAction, saveSeriesAction, setDelayAction, startSeriesAction, type TriggerInput } from "../actions";
import { TriggerFields } from "../trigger-fields";

const UNITS = { minutes: 1, hours: 60, days: 1440 } as const;
type Unit = keyof typeof UNITS;
type Message = { id: string; name: string; subject: string; delayMinutes: number; results: Awaited<ReturnType<typeof newsletterResults>>["totals"] };
type Props = { id: string; brandId: string; status: (typeof SERIES_STATUSES)[number]; wasOn: boolean; savedAt: Date; missing: string[]; sender: string | null; due: { people: number; since: Date | null }; lists: { value: string; label: string }[]; templates: { value: string; label: string }[]; initial: { name: string; on: TriggerInput }; messages: Message[] };

export function SeriesEditor({ id, brandId, status, wasOn, savedAt, missing, sender, due, lists, templates, initial, messages }: Props) {
  const t = useTranslations("marketing.series");
  const errorText = useErrorText("marketing");
  const format = useFormatter();
  const router = useRouter();
  const toast = useToast();
  const [name, setName] = useState(initial.name);
  const [on, setOn] = useState(initial.on);
  const [template, setTemplate] = useState(messages.length ? "" : (templates[0]?.value ?? ""));
  const [own, setOwn] = useState("");
  const [error, setError] = useState<{ at: "settings" | "messages" | "start"; text: string }>();
  const [pending, start] = useTransition();
  const isOn = status === "active";
  const run = (at: "settings" | "messages" | "start", act: () => Promise<{ ok: boolean; error?: string }>, done: string, then?: () => void) =>
    start(async () => {
      setError(undefined);
      const result = await act();
      if (!result.ok) return setError({ at, text: errorText(result.error ?? "generic") });
      toast({ title: done });
      then?.();
    });
  const unsaved = name !== initial.name || JSON.stringify(on) !== JSON.stringify(initial.on);

  return (
    <>
      <section aria-labelledby="messages-title" className="grid gap-4">
        <div className="grid gap-1">
          <h2 id="messages-title" className="text-base font-medium">
            {t("messages")}
          </h2>
          <p className="max-w-prose text-sm text-text-secondary">{t(isOn ? "pauseToEdit" : wasOn ? "onlyAtTheEnd" : "messagesHelp")}</p>
        </div>
        {messages.length > 0 && (
          <ol className="surface-panel divide-y divide-border">
            {messages.map((message, i) => (
              <li key={message.id} className="grid gap-3 p-4 @2xl/main:grid-cols-[1fr_auto] @2xl/main:items-center">
                <div className="grid min-w-0 gap-1">
                  <p className="text-sm font-medium [overflow-wrap:anywhere]">
                    <span className="tabular-nums">{i + 1}.</span> {message.name}
                  </p>
                  <p className="text-sm text-text-secondary [overflow-wrap:anywhere]">{message.subject}</p>
                  {wasOn && <p className="text-xs text-muted-foreground tabular-nums">{t("numbers", { sent: format.number(message.results.sent), clicked: format.number(message.results.clicked), unsubscribed: format.number(message.results.unsubscribed), bounced: format.number(message.results.bounced) })}</p>}
                </div>
                <div className="flex flex-wrap items-end gap-2">
                  <Delay
                    key={message.delayMinutes}
                    n={i + 1}
                    minutes={message.delayMinutes}
                    disabled={pending || isOn}
                    onSave={(minutes) => run("messages", () => setDelayAction(id, message.id, minutes), t("delaySaved"))}
                  />
                  {!isOn && (
                    <Link href={`/marketing/series/${id}/${message.id}`} className={buttonVariants({ variant: "secondary" })} aria-label={t("editMessage", { name: message.name })}>
                      {t("edit")}
                    </Link>
                  )}
                  {!wasOn && <RemoveDialog trigger={t("remove")} triggerLabel={t("removeMessage", { name: message.name })} title={t("removeTitle", { name: message.name })} body={t("removeBody")} confirm={t("remove")} disabled={pending} onConfirm={() => run("messages", () => removeMessageAction(id, message.id), t("removed"))} />}
                </div>
              </li>
            ))}
          </ol>
        )}
        {!isOn && messages.length < 10 && (
          templates.length > 0 ? (
            <div className="flex flex-wrap items-end gap-2">
              <div className="grid w-64 max-w-full gap-1.5">
                <Label htmlFor="message-template">{t("template")}</Label>
                <Select id="message-template" value={template} onValueChange={setTemplate} options={templates} placeholder={t("chooseTemplate")} />
              </div>
              {/* A day after the one before is what most series want; the first one goes at once. The template is chosen each
                  time: a second press must not add the same message, which people would get twice. */}
              <Button type="button" variant="secondary" disabled={pending || !template} onClick={() => run("messages", () => addMessageAction(id, template, messages.length ? UNITS.days : 0, messages.length), t("added"), () => setTemplate(""))}>
                {t("addMessage")}
              </Button>
            </div>
          ) : (
            <p className="text-sm">
              {t("noTemplate")}{" "}
              <Link href="/marketing/templates" className="underline underline-offset-2">
                {t("toTemplates")}
              </Link>
            </p>
          )
        )}
        <FormMessage error={error?.at === "messages" ? error.text : undefined} />
      </section>

      <form
        method="post"
        className="surface-panel grid gap-4 p-5"
        onSubmit={(e) => {
          e.preventDefault();
          run("settings", () => saveSeriesAction(id, name, on), t("saved"));
        }}
      >
        <h2 className="text-base font-medium">{t("settings")}</h2>
        <div className="grid items-start gap-4 @2xl/main:grid-cols-3">
          <Field id="series-name" label={t("name")} required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
          <TriggerFields id="series" lists={lists} value={on} onChange={setOn} disabled={wasOn} />
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="secondary" disabled={pending || !unsaved}>
            {t("save")}
          </Button>
          {!wasOn && <RemoveDialog trigger={t("delete")} title={t("deleteTitle", { name: initial.name })} body={t("deleteBody")} confirm={t("delete")} disabled={pending} onConfirm={() => run("settings", () => deleteSeriesAction(id), t("deleted"), () => router.push("/marketing/series"))} />}
        </div>
        <FormMessage error={error?.at === "settings" ? error.text : undefined} />
      </form>

      <section aria-labelledby="switch-title" className="surface-panel grid gap-4 p-5">
        <h2 id="switch-title" className="text-base font-medium">
          {t(isOn ? "isOn" : "turnOn")}
        </h2>
        {isOn ? (
          <>
            <p className="max-w-prose text-sm text-text-secondary">{t("isOnHelp")}</p>
            <div>
              <Button type="button" variant="secondary" disabled={pending} onClick={() => run("start", () => pauseSeriesAction(id), t("paused"))}>
                {t("pause")}
              </Button>
            </div>
          </>
        ) : missing.length > 0 ? (
          <Missing missing={missing} brandId={brandId} />
        ) : (
          <form
            method="post"
            className="grid max-w-prose gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              const password = own;
              setOwn("");
              run("start", () => startSeriesAction(id, savedAt, password), t("started"));
            }}
          >
            <p className="text-sm">{t("turnOnHelp", { sender: sender ?? "", count: messages.length })}</p>
            {due.people > 0 && due.since && <p className="text-sm text-warning">{t("dueNow", { count: due.people, since: format.dateTime(due.since, { dateStyle: "medium", timeStyle: "short" }) })}</p>}
            <div className="max-w-md">
              <OwnPasswordField id="series-own-password" value={own} onChange={setOwn} />
            </div>
            <div className="grid gap-2">
              <div>
                <Button type="submit" pending={pending} disabled={unsaved}>
                  {t("turnOn")}
                </Button>
              </div>
              {unsaved && <p className="text-sm text-text-secondary">{t("saveFirst")}</p>}
            </div>
          </form>
        )}
        <FormMessage error={error?.at === "start" ? error.text : undefined} />
      </section>
    </>
  );
}

/** How long after the message before (the first one: after the start), in the largest unit that fits. */
function Delay({ n, minutes, disabled, onSave }: { n: number; minutes: number; disabled: boolean; onSave: (minutes: number) => void }) {
  const t = useTranslations("marketing.series");
  const fits = (["days", "hours", "minutes"] as const).find((unit) => minutes > 0 && minutes % UNITS[unit] === 0) ?? "minutes";
  const [unit, setUnit] = useState<Unit>(fits);
  const [amount, setAmount] = useState(String(minutes / UNITS[fits]));
  const wanted = Math.round(Number(amount) * UNITS[unit]);
  return (
    <div className="flex flex-wrap items-end gap-2">
      <div className="grid gap-1.5">
        <Label htmlFor={`delay-${n}`}>{t(n === 1 ? "afterStart" : "afterPrevious")}</Label>
        <Input id={`delay-${n}`} type="number" min={0} max={129600} className="w-24" disabled={disabled} value={amount} onChange={(e) => setAmount(e.target.value)} />
      </div>
      <Select aria-label={t("unitOf", { n })} className="w-28" disabled={disabled} value={unit} onValueChange={(chosen) => setUnit(chosen as Unit)} options={(["minutes", "hours", "days"] as const).map((value) => ({ value, label: t(`units.${value}`) }))} />
      {wanted !== minutes && amount !== "" && (
        <Button type="button" variant="secondary" disabled={disabled} onClick={() => onSave(wanted)}>
          {t("saveDelay")}
        </Button>
      )}
    </div>
  );
}
