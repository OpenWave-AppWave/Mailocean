"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { type ReactNode, useState, useTransition } from "react";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { OwnPasswordField } from "@/components/own-password-field";
import { Replaceable } from "@/components/replaceable";
import { useToast } from "@/components/toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { SecretName } from "@/lib/app-secrets";
import { useErrorText } from "@/lib/error-text";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { clearSecretAction } from "./actions";
import { RemoveDialog } from "./remove-dialog";

/** `warning`: why the saved key does not work now. */
export type KeyStatus = { name: SecretName; set: boolean; last4: string | null; changed: string | null; warning?: string | null };

/** One key: what is saved, replacing it and removing it. */
export function ApiKeyCard({ status }: { status: KeyStatus }) {
  const t = useTranslations("integrations.keys");
  const label = t(`names.${status.name}`);
  return (
    <li className="grid gap-3 surface-panel p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 className="text-base font-medium">{label}</h3>
        {status.set ? <Badge variant={status.warning ? "warning" : "success"}>{t("source.panel", { last4: status.last4 ?? "" })}</Badge> : <Badge variant="neutral">{t("source.none")}</Badge>}
      </div>
      <p className="text-sm text-text-secondary">{t(`purpose.${status.name}`)}</p>
      <Replaceable
        name={label}
        saved={status.set}
        attention={Boolean(status.warning)}
        summary={
          <div className="grid gap-3">
            {status.changed && <p className="text-xs text-muted-foreground">{status.changed}</p>}
            {status.warning && <p className="bg-warning/10 px-3 py-2 text-sm text-warning">{status.warning}</p>}
          </div>
        }
        actions={<RemoveKey name={status.name} label={label} />}
      >
        {({ done, cancel }) => <KeyForm name={status.name} label={label} done={done} cancel={cancel} />}
      </Replaceable>
    </li>
  );
}

/** These two name the provider; every other code goes through the shared fallback. */
function useKeyErrorText(label: string) {
  const t = useTranslations("integrations.keys");
  const errorText = useErrorText("integrations.keys");
  return (code: string) => (code === "key_invalid" || code === "key_unverified" ? t(`errors.${code}`, { name: label }) : errorText(code));
}

function KeyForm({ name, label, done, cancel }: { name: SecretName; label: string; done: () => void; cancel: (disabled?: boolean) => ReactNode }) {
  const t = useTranslations("integrations.keys");
  const errorText = useKeyErrorText(label);
  const router = useRouter();
  const toast = useToast();
  const [value, setValue] = useState("");
  const [own, setOwn] = useState("");
  const [error, setError] = useState<string>();
  const [pending, start] = useLongTask();
  const id = `key-${name}`;
  return (
    <form
      method="post"
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          setError(undefined);
          const result = await runLong("saveSecret", { name, value }, own);
          setOwn("");
          if (!result.ok) return setError(errorText(result.error));
          setValue("");
          done();
          toast({ title: t("saved", { name: label }) });
          router.refresh();
        });
      }}
    >
      <div className="grid items-start gap-4 sm:grid-cols-2">
        <Field id={id} type="password" label={t("label", { name: label })} placeholder={t("placeholder")} required autoComplete="off" spellCheck={false} value={value} onChange={(e) => setValue(e.target.value)} />
        <OwnPasswordField id={`${id}-own-password`} value={own} onChange={setOwn} />
      </div>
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

function RemoveKey({ name, label }: { name: SecretName; label: string }) {
  const t = useTranslations("integrations.keys");
  const errorText = useKeyErrorText(label);
  const router = useRouter();
  const toast = useToast();
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  return (
    <>
      <RemoveDialog
        trigger={t("remove")}
        triggerLabel={t("removeFor", { name: label })}
        title={t("removeTitle", { name: label })}
        body={t(`removeBody.${name}`)}
        confirm={t("removeConfirm")}
        disabled={pending}
        onConfirm={() =>
          startTransition(async () => {
            setError(undefined);
            const result = await clearSecretAction(name);
            if (!result.ok) return setError(errorText(result.error));
            toast({ title: t("removed", { name: label }) });
            router.refresh();
          })
        }
      />
      <FormMessage className="basis-full" error={error} />
    </>
  );
}
