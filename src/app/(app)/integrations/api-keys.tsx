"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { FormMessage } from "@/components/form-message";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { SecretName } from "@/lib/app-secrets";
import { clearSecretAction, saveSecretAction } from "./actions";

export type KeyStatus = { name: SecretName; source: "panel" | "env" | "none"; envFallback: boolean; last4: string | null; changed: string | null };

/** One key: where it comes from now, a field to replace it, and removal of the panel copy. */
export function ApiKeyCard({ status }: { status: KeyStatus }) {
  const t = useTranslations("integrations.keys");
  const router = useRouter();
  const [value, setValue] = useState("");
  const [message, setMessage] = useState<{ error?: string; success?: string }>({});
  const [pending, startTransition] = useTransition();
  const label = t(`names.${status.name}`);
  const id = `key-${status.name}`;

  const save = () =>
    startTransition(async () => {
      setMessage({});
      const result = await saveSecretAction({ name: status.name, value });
      if (!result.ok) return setMessage({ error: t(`errors.${result.error}`, { name: label }) });
      setValue("");
      setMessage({ success: t("saved") });
      router.refresh();
    });
  const remove = () =>
    startTransition(async () => {
      setMessage({});
      const result = await clearSecretAction(status.name);
      if (!result.ok) return setMessage({ error: t(`errors.${result.error}`, { name: label }) });
      setMessage({ success: status.envFallback ? t("removedFallback") : t("removed") });
      router.refresh();
    });

  return (
    <li className="grid gap-3 rounded-lg border border-border/70 p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 className="text-sm font-semibold">{label}</h3>
        <span className={status.source === "none" ? "text-xs text-text-secondary" : "inline-flex items-center gap-1.5 text-xs font-medium text-success"}>
          {status.source !== "none" && <span aria-hidden className="size-1.5 rounded-full bg-current" />}
          {status.source === "panel" ? t("source.panel", { last4: status.last4 ?? "" }) : t(`source.${status.source}`)}
        </span>
      </div>
      <p className="text-sm text-text-secondary">{t(`purpose.${status.name}`)}</p>
      {status.changed && <p className="text-xs text-muted-foreground">{status.changed}</p>}
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <div className="grid min-w-56 flex-1 gap-1.5">
          <Label htmlFor={id}>{t("label", { name: label })}</Label>
          <Input id={id} type="password" autoComplete="off" spellCheck={false} placeholder={t("placeholder")} value={value} onChange={(e) => setValue(e.target.value)} />
        </div>
        <Button type="submit" pending={pending} disabled={!value.trim()}>
          {t("save")}
        </Button>
        {status.source === "panel" && (
          <Button type="button" variant="ghost" className="text-destructive" disabled={pending} onClick={remove}>
            {t("remove")}
          </Button>
        )}
      </form>
      <FormMessage error={message.error} success={message.success} />
    </li>
  );
}
