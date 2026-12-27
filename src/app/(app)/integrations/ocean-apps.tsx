"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect, useOptimistic, useState, useTransition } from "react";
import { CopyField } from "@/components/copy-field";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { OwnPasswordField } from "@/components/own-password-field";
import { NativeSelect } from "@/components/native-select";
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import type { ConnectionSettings } from "@/db/schema";
import type { ConnectionRow } from "@/lib/connect/connections";
import type { HandoverWindow, Target } from "@/lib/connect/handover";
import type { PeerApp } from "@/lib/connect/peer";
import { useErrorText } from "@/lib/error-text";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { saveHydrophoneAction } from "../crm/actions";
import { TargetFields } from "../crm/handover";
import { acceptPeopleAction, createConnectionCodeAction } from "./actions";

type OpenStage = NonNullable<ConnectionSettings["stages"]>[string];
const OPEN: OpenStage[] = ["new", "in_progress", "meeting", "proposal"];
const NAMES: Record<PeerApp, string> = { adtsunami: "ADTsunami", hydrophone: "Hydrophone" };

/** One Ocean app: connected (test, disconnect), or the two ways to connect it. */
export function OceanApp({ app, connection }: { app: PeerApp; connection: ConnectionRow | null }) {
  const t = useTranslations("integrations.ocean");
  const name = NAMES[app];
  return (
    <li className="surface-panel grid gap-4 p-4">
      <div className="grid gap-1">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <h3 className="text-base font-medium">{name}</h3>
          <Badge variant={connection ? "success" : "neutral"}>{t(connection ? "on" : "off")}</Badge>
        </div>
        <p className="text-sm text-text-secondary">{t(`purpose.${app}`)}</p>
      </div>
      {connection ? <Connected name={name} connection={connection} /> : <Connect app={app} name={name} />}
    </li>
  );
}

function Connected({ name, connection: c }: { name: string; connection: ConnectionRow }) {
  const t = useTranslations("integrations.ocean");
  const format = useFormatter();
  const cancel = useTranslations("common")("cancel");
  const errorText = useErrorText("integrations.ocean");
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useLongTask();
  const time = (d: Date) => format.dateTime(d, { dateStyle: "medium", timeStyle: "short" });
  return (
    <>
      <div className="grid gap-1 text-sm">
        <p className="[overflow-wrap:anywhere]">{c.baseUrl}</p>
        <p className="text-xs text-muted-foreground">
          {t("since", { name: c.by ?? "—", date: c.since ? time(c.since) : "—" })}
          {c.lastSuccessAt && ` · ${t("lastSuccess", { date: time(c.lastSuccessAt) })}`}
        </p>
        {c.lastError && c.lastErrorAt && <p className="text-destructive">{t("lastError", { date: time(c.lastErrorAt), error: errorText(c.lastError) })}</p>}
      </div>
      {c.app === "hydrophone" && <HydrophoneSettings connectionId={c.id} />}
      {c.app === "adtsunami" && <AcceptPeople connectionId={c.id} accepts={c.acceptPeople} />}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="secondary"
          pending={pending}
          aria-label={t("testNamed", { name })}
          onClick={() =>
            start(async () => {
              const result = await runLong("testConnection", c.id);
              toast(result.ok ? { title: t("testOk", { name }) } : { title: errorText(result.error), variant: "error" });
              router.refresh();
            })
          }
        >
          {t("test")}
        </Button>
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button type="button" variant="ghost" className="text-destructive" disabled={pending} aria-label={t("disconnectNamed", { name })}>
              {t("disconnect")}
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t("disconnectTitle", { name })}</AlertDialogTitle>
              <AlertDialogDescription>{t("disconnectBody", { name })}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{cancel}</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                onClick={() =>
                  start(async () => {
                    const result = await runLong("disconnectApp", c.id);
                    toast(result.ok ? { title: t(result.told ? "disconnected" : "disconnectedAlone", { name }) } : { title: errorText(result.error), variant: "error" });
                    router.refresh();
                  })
                }
              >
                {t("disconnect")}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    </>
  );
}

/** Off until a member turns it on: only then may somebody in ADTsunami put a person into a campaign here. */
function AcceptPeople({ connectionId, accepts }: { connectionId: string; accepts: boolean }) {
  const t = useTranslations("integrations.ocean");
  const errorText = useErrorText("integrations.ocean");
  const toast = useToast();
  const [checked, setChecked] = useOptimistic(accepts);
  const [, start] = useTransition();
  return (
    <div className="grid">
      <label className="flex min-h-8 items-center gap-2 text-sm pointer-coarse:min-h-11">
        <Checkbox
          checked={checked}
          aria-describedby="accept-people"
          onChange={(e) => {
            const next = e.target.checked;
            start(async () => {
              setChecked(next);
              const result = await acceptPeopleAction(connectionId, next);
              if (!result.ok) toast({ title: errorText(result.error), variant: "error" });
            });
          }}
        />
        {t("accept")}
      </label>
      <p id="accept-people" className="max-w-prose pl-6 text-xs text-muted-foreground">
        {t("acceptBody")}
      </p>
    </div>
  );
}

/** Where a lead lands in Hydrophone, and which of our stages its open stages stand for; the lists are asked of Hydrophone. */
function HydrophoneSettings({ connectionId }: { connectionId: string }) {
  const t = useTranslations("integrations.ocean");
  const tCrm = useTranslations("crm");
  const errorText = useErrorText("handover");
  const toast = useToast();
  const [data, setData] = useState<HandoverWindow | null>(null);
  const [target, setTarget] = useState<Target | null>(null);
  const [stages, setStages] = useState<HandoverWindow["stages"]>({});
  const [error, setError] = useState<string>();
  const [loading, load] = useLongTask();
  const [saving, save] = useTransition();
  return (
    <div className="grid gap-3">
      <div className="grid gap-1">
        <h4 className="text-sm font-medium">{t("place")}</h4>
        <p className="text-sm text-text-secondary">{t("placeBody")}</p>
      </div>
      {data && target ? (
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            save(async () => {
              setError(undefined);
              const result = await saveHydrophoneAction(connectionId, { target, stages });
              if (!result.ok) return setError(errorText(result.error));
              toast({ title: t("placeSaved") });
              setData(null);
            });
          }}
        >
          <TargetFields id="default" pipelines={data.pipelines} members={data.members} value={target} onChange={setTarget} />
          <fieldset className="grid gap-3">
            <legend className="mb-1 text-sm font-medium">{t("stages")}</legend>
            <p className="max-w-prose text-sm text-text-secondary">{t("stagesBody")}</p>
            {data.pipelines.map((p) => (
              <ul key={p.id} aria-label={p.name} className="grid gap-2">
                {p.stages.map((st) => (
                  <li key={st.id} className="grid items-center gap-x-4 gap-y-1 sm:grid-cols-[minmax(0,1fr)_minmax(0,14rem)]">
                    <Label htmlFor={`stage-${st.id}`} className="[overflow-wrap:anywhere]">
                      {data.pipelines.length > 1 ? `${p.name}: ${st.name}` : st.name}
                    </Label>
                    <NativeSelect
                      id={`stage-${st.id}`}
                      value={stages[st.id] ?? ""}
                      onChange={(e) => {
                        const others = Object.entries(stages).filter(([id]) => id !== st.id);
                        setStages(Object.fromEntries(e.target.value ? [...others, [st.id, e.target.value as OpenStage]] : others));
                      }}
                    >
                      <option value="">{t("stageKept")}</option>
                      {OPEN.map((s) => (
                        <option key={s} value={s}>
                          {tCrm(`stages.${s}`)}
                        </option>
                      ))}
                    </NativeSelect>
                  </li>
                ))}
              </ul>
            ))}
          </fieldset>
          <div>
            <Button type="submit" size="sm" variant="secondary" pending={saving}>
              {t("placeSave")}
            </Button>
          </div>
        </form>
      ) : (
        <div>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            pending={loading}
            onClick={() =>
              load(async () => {
                setError(undefined);
                const result = await runLong("handoverWindow", []);
                if (!result.ok) return setError(errorText(result.error));
                if (!result.target) return setError(errorText("target_missing"));
                setData(result);
                setTarget(result.target);
                setStages(result.stages);
              })
            }
          >
            {t("placeChoose")}
          </Button>
        </div>
      )}
      <FormMessage error={error} />
    </div>
  );
}

function Connect({ app, name }: { app: PeerApp; name: string }) {
  const t = useTranslations("integrations.ocean");
  const format = useFormatter();
  const errorText = useErrorText("integrations.ocean");
  const router = useRouter();
  const toast = useToast();
  const [made, setMade] = useState<{ code: string; address: string; peer: string; expiresAt: Date } | null>(null);
  const [codeError, setCodeError] = useState<string>();
  const [making, startMaking] = useTransition();
  const [address, setAddress] = useState("");
  const [own, setOwn] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string>();
  const [pending, start] = useLongTask();

  // The other app opens the connection: look for it while the code can still be used.
  useEffect(() => {
    if (!made) return;
    const timer = setInterval(() => (new Date() > made.expiresAt ? setMade(null) : router.refresh()), 10_000);
    return () => clearInterval(timer);
  }, [made, router]);

  return (
    <div className="grid gap-5 md:grid-cols-2 md:gap-x-8">
      {/* Both ways need these: a code works only for the app at this address, and a session alone connects nothing. */}
      <div className="grid gap-4 md:col-span-2 md:max-w-md">
        <Field id={`${app}-address`} label={t("address", { name })} help={t("addressHint")} type="url" required maxLength={300} placeholder={`https://${app}.example.com`} value={address} onChange={(e) => setAddress(e.target.value)} autoComplete="off" />
        <OwnPasswordField id={`${app}-own-password`} value={own} onChange={setOwn} required={false} />
      </div>
      <section aria-labelledby={`${app}-make`} className="grid content-start gap-3">
        <h4 id={`${app}-make`} className="text-sm font-medium">
          {t("makeTitle")}
        </h4>
        <p className="text-sm text-text-secondary">{t("makeBody", { name })}</p>
        <div>
          <Button
            type="button"
            variant="secondary"
            pending={making}
            aria-label={t(made ? "makeAgainNamed" : "makeNamed", { name })}
            onClick={() =>
              startMaking(async () => {
                setCodeError(undefined);
                const result = await createConnectionCodeAction(app, address, own);
                setOwn("");
                // A failed second press leaves the code that still works in sight.
                if (result.ok) setMade(result);
                else setCodeError(errorText(result.error));
              })
            }
          >
            {t(made ? "makeAgain" : "make")}
          </Button>
        </div>
        {made && (
          <div role="status" className="grid gap-2">
            <p className="text-sm">{t("made", { name, address: made.peer, time: format.dateTime(made.expiresAt, { timeStyle: "short" }) })}</p>
            <CopyField value={made.address} label={t("ourAddress")} />
            <CopyField value={made.code} label={t("ourCode")} />
          </div>
        )}
        <FormMessage error={codeError} />
      </section>
      <form
        aria-labelledby={`${app}-paste`}
        className="grid content-start gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            setError(undefined);
            const result = await runLong("connectApp", { app, address, code }, own);
            setOwn("");
            if (!result.ok) return setError(errorText(result.error));
            toast({ title: t("connected", { name }) });
            router.refresh();
          });
        }}
      >
        <h4 id={`${app}-paste`} className="text-sm font-medium">
          {t("pasteTitle")}
        </h4>
        <p className="text-sm text-text-secondary">{t("pasteBody", { name })}</p>
        <Field id={`${app}-code`} label={t("code")} required maxLength={200} value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" spellCheck={false} />
        <div>
          <Button type="submit" pending={pending} aria-label={t("connectNamed", { name })}>
            {t("connect")}
          </Button>
        </div>
        <FormMessage error={error} />
      </form>
    </div>
  );
}
