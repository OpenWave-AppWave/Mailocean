"use client";

import { useErrorText } from "@/lib/error-text";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { FormMessage } from "@/components/form-message";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { SecretName } from "@/lib/app-secrets";
import { clearSecretAction } from "./actions";
import { AppIcon } from "./app-icon";

export type KeyStatus = { name: SecretName; set: boolean; last4: string | null; changed: string | null; warning?: string | null };

/** One key: where it comes from now, a field to replace it, and removal of the panel copy. */
export function ApiKeyCard({ status }: { status: KeyStatus }) {
  const t = useTranslations("integrations.keys");
  const router = useRouter();
  const [value, setValue] = useState("");
  const [message, setMessage] = useState<{ error?: string; success?: string }>({});
  const sharedError = useErrorText("integrations.keys");
  // These two name the provider; every other code goes through the shared fallback.
  const errorText = (code: string) =>
    code === "key_invalid" ? t("errors.key_invalid", { name: label }) : code === "key_unverified" ? t("errors.key_unverified", { name: label }) : sharedError(code);
  const [saving, startSaving] = useLongTask();
  const [removing, startTransition] = useTransition();
  const pending = saving || removing;
  const label = t(`names.${status.name}`);
  const id = `key-${status.name}`;

  const save = () =>
    startSaving(async () => {
      setMessage({});
      const result = await runLong("saveSecret", { name: status.name, value });
      if (!result.ok) return setMessage({ error: errorText(result.error) });
      setValue("");
      setMessage({ success: t("saved") });
      router.refresh();
    });
  const remove = () =>
    startTransition(async () => {
      setMessage({});
      const result = await clearSecretAction(status.name);
      if (!result.ok) return setMessage({ error: errorText(result.error) });
      setMessage({ success: t("removed") });
      router.refresh();
    });

  return (
    <li className="grid gap-3 rounded-lg border border-border/70 p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <AppIcon app={status.name.startsWith("microsoft") ? "microsoft" : status.name} size={20} />
          {label}
        </h3>
        <span className={status.set ? "inline-flex items-center gap-1.5 text-xs font-medium text-success" : "text-xs text-text-secondary"}>
          {status.set && <span aria-hidden className="size-1.5 rounded-full bg-current" />}
          {status.set ? t("source.panel", { last4: status.last4 ?? "" }) : t("source.none")}
        </span>
      </div>
      <p className="text-sm text-text-secondary">{t(`purpose.${status.name}`)}</p>
      {status.changed && <p className="text-xs text-muted-foreground">{status.changed}</p>}
      {status.warning && <p className="rounded-md bg-warning/10 px-3 py-2 text-sm text-warning">{status.warning}</p>}
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <div className="grid min-w-[min(14rem,100%)] flex-1 gap-1.5">
          <Label htmlFor={id}>{t("label", { name: label })}</Label>
          <Input id={id} type="password" autoComplete="off" spellCheck={false} placeholder={t("placeholder")} value={value} onChange={(e) => setValue(e.target.value)} />
        </div>
        <Button type="submit" pending={pending} disabled={!value.trim()}>
          {t("save")}
        </Button>
        {status.set && (
          <Button type="button" variant="ghost" className="text-destructive" disabled={pending} onClick={remove}>
            {t("remove")}
          </Button>
        )}
      </form>
      <FormMessage error={message.error} success={message.success} />
    </li>
  );
}
