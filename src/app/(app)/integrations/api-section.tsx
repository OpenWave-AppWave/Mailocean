"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { CopyField } from "@/components/copy-field";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { OwnPasswordField } from "@/components/own-password-field";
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
import { Checkbox, Radio } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import type { KeyRow } from "@/lib/connect/keys";
import { useErrorText } from "@/lib/error-text";
import { useLongTask } from "@/lib/use-long-task";
import { createApiKeyAction, revokeApiKeyAction } from "./actions";

const EXTRA = { api: ["pii:read", "replies:read", "write"], mcp: ["write"], mail: [] } as const;
/** What every key of a kind has. */
const BASE = { api: "read", mcp: "mcp", mail: "mail:send" } as const;
type Kind = keyof typeof EXTRA;
type Extra = (typeof EXTRA)["api"][number];
const DAYS = ["30", "90", "365", "never"] as const;

/** API keys: the working ones with what they may do, and a form for a new one. The key itself is shown once. */
export function ApiSection({ keys, brands }: { keys: KeyRow[]; brands: { id: string; name: string }[] }) {
  const t = useTranslations("integrations.api");
  const format = useFormatter();
  const errorText = useErrorText();
  const toast = useToast();
  const [name, setName] = useState("");
  const [kind, setKind] = useState<Kind>("api");
  const [extra, setExtra] = useState<Extra[]>([]);
  const [brand, setBrand] = useState(brands[0]?.id ?? "");
  const [days, setDays] = useState<string>("90");
  const [made, setMade] = useState<{ name: string; key: string } | null>(null);
  const [own, setOwn] = useState("");
  const [error, setError] = useState<string>();
  const [pending, start] = useLongTask();
  // A reply's text is personal data: one permission brings the other, and losing that one takes it away.
  const toggle = (scope: Extra, on: boolean) => {
    const pair = scope === (on ? "replies:read" : "pii:read") ? ["pii:read", "replies:read"] : [scope];
    setExtra(EXTRA.api.filter((s) => (pair.includes(s) ? on : extra.includes(s))));
  };
  const date = (d: Date) => format.dateTime(d, { dateStyle: "medium" });

  return (
    <div className="grid gap-6">
      {keys.length === 0 ? (
        <p className="text-sm text-text-secondary">{t("empty")}</p>
      ) : (
        <ul aria-label={t("list")} className="grid divide-y divide-border">
          {keys.map((k) => (
            <li key={k.id} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 py-3 first:pt-0">
              <div className="grid min-w-0 gap-1 text-sm">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="min-w-0 font-medium break-words">{k.name}</span>
                  <span className="font-mono text-xs text-text-secondary">…{k.last4}</span>
                  {k.expired && <Badge variant="neutral">{t("expired")}</Badge>}
                </div>
                <p className="text-text-secondary">{k.scopes.map((s) => t(`scopes.${s === "write" && k.scopes.includes("mcp") ? "propose" : (s as "read")}`)).join(" · ")}{k.brand && `: ${k.brand}`}</p>
                <p className="text-xs text-muted-foreground">
                  {t("created", { name: k.createdBy ?? "—", date: date(k.createdAt) })}
                  {" · "}
                  {k.expiresAt ? t(k.expired ? "expiredOn" : "expiresOn", { date: date(k.expiresAt) }) : t("noExpiry")}
                  {" · "}
                  {k.lastUsedAt ? t("lastUsed", { date: format.dateTime(k.lastUsedAt, { dateStyle: "medium", timeStyle: "short" }) }) : t("neverUsed")}
                </p>
              </div>
              <ConfirmRevoke
                label={t("revoke")}
                ariaLabel={t("revokeNamed", { name: k.name })}
                title={t("revokeTitle", { name: k.name })}
                body={t(k.brand ? "revokeBodyMail" : "revokeBody")}
                confirm={t("revokeConfirm")}
                option={k.signups > 0 ? t("endSignups", { count: k.signups }) : undefined}
                onConfirm={async (endSignups) => {
                  const result = await revokeApiKeyAction(k.id, endSignups);
                  if (result.ok && made?.key.endsWith(k.last4)) setMade(null);
                  toast(result.ok ? { title: t("revoked") } : { title: errorText(result.error), variant: "error" });
                }}
              />
            </li>
          ))}
        </ul>
      )}

      {made && (
        <div role="status" className="grid gap-2">
          <p className="text-sm font-medium">{t("madeTitle", { name: made.name })}</p>
          <CopyField value={made.key} label={t("madeLabel")} />
          <p className="text-sm text-text-secondary">{t("madeOnce")}</p>
        </div>
      )}

      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            setError(undefined);
            setMade(null);
            const result = await createApiKeyAction({ name, scopes: [BASE[kind], ...extra], brandId: kind === "mail" ? brand : null, days: days === "never" ? null : (Number(days) as 30 | 90 | 365) }, own);
            setOwn("");
            if (!result.ok) return setError(errorText(result.error));
            setMade({ name: name.trim(), key: result.key });
            setName("");
            setExtra([]);
          });
        }}
      >
        <Field id="api-key-name" label={t("name")} help={t("nameHelp")} required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
        <fieldset className="grid gap-2">
          <legend className="mb-1 text-sm font-medium">{t("kind")}</legend>
          {(["api", "mail", "mcp"] as const).map((k) => (
            <div key={k} className="grid">
              <label className="flex min-h-8 items-center gap-2 text-sm pointer-coarse:min-h-11">
                <Radio
                  name="api-key-kind"
                  checked={kind === k}
                  disabled={k === "mail" && brands.length === 0}
                  aria-describedby={`api-kind-${k}`}
                  onChange={() => {
                    setKind(k);
                    setExtra([]);
                  }}
                />
                {t(`kinds.${k}`)}
              </label>
              <p id={`api-kind-${k}`} className="pl-6 text-xs text-muted-foreground">
                {t(k === "mail" && brands.length === 0 ? "noBrand" : `kindHelp.${k}`)}
              </p>
            </div>
          ))}
        </fieldset>
        {kind === "mail" && (
          <div className="grid max-w-80 gap-1.5">
            <Label htmlFor="api-key-brand">{t("brand")}</Label>
            <Select id="api-key-brand" value={brand} onValueChange={setBrand} options={brands.map((b) => ({ value: b.id, label: b.name }))} />
          </div>
        )}
        <fieldset className="grid gap-2">
          <legend className="mb-1 text-sm font-medium">{t("access")}</legend>
          <label className="flex min-h-8 items-center gap-2 text-sm pointer-coarse:min-h-11">
            <Checkbox checked disabled readOnly />
            {t(kind === "mail" ? "scopes.mail:send" : "scopes.read")}
          </label>
          {EXTRA[kind].map((s) => (
            <div key={s} className="grid">
              <label className="flex min-h-8 items-center gap-2 text-sm pointer-coarse:min-h-11">
                <Checkbox checked={extra.includes(s)} aria-describedby={`api-scope-${s}`} onChange={(e) => toggle(s, e.target.checked)} />
                {t(`scopes.${kind === "mcp" ? "propose" : s}`)}
              </label>
              <p id={`api-scope-${s}`} className="pl-6 text-xs text-muted-foreground">
                {t(`scopeHelp.${kind === "mcp" ? "propose" : s}`)}
              </p>
            </div>
          ))}
        </fieldset>
        <div className="grid max-w-60 gap-1.5">
          <Label htmlFor="api-key-days">{t("expiry")}</Label>
          <Select id="api-key-days" value={days} onValueChange={setDays} options={DAYS.map((d) => ({ value: d, label: d === "never" ? t("never") : t("days", { days: Number(d) }) }))} />
        </div>
        <OwnPasswordField id="api-key-own-password" value={own} onChange={setOwn} />
        <div>
          <Button type="submit" pending={pending}>
            {t("create")}
          </Button>
        </div>
        <FormMessage error={error} />
      </form>
    </div>
  );
}

/** The small action at the end of a row that ends somebody's access, with its question. */
export function ConfirmRevoke({ label, ariaLabel, title, body, confirm, option, onConfirm }: { label: string; ariaLabel: string; title: string; body: string; confirm: string; /** Something more to do with it, off at first. */ option?: string; onConfirm: (chosen: boolean) => Promise<void> }) {
  const cancel = useTranslations("common")("cancel");
  const [pending, startTransition] = useTransition();
  const [chosen, setChosen] = useState(false);
  return (
    <AlertDialog onOpenChange={() => setChosen(false)}>
      <AlertDialogTrigger asChild>
        <Button type="button" size="sm" variant="ghost" className="text-destructive" pending={pending} aria-label={ariaLabel}>
          {label}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{body}</AlertDialogDescription>
        </AlertDialogHeader>
        {option && (
          <label className="flex items-start gap-2 text-sm">
            <Checkbox className="mt-0.5" checked={chosen} onChange={(e) => setChosen(e.target.checked)} />
            {option}
          </label>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>{cancel}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={() => startTransition(() => onConfirm(chosen))}>
            {confirm}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
