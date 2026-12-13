"use client";

import { useTranslations } from "next-intl";
import { Field } from "@/components/field";
import { Label } from "@/components/ui/label";
import type { SettingsInput } from "./actions";

export type SettingsValues = { [K in keyof SettingsInput]: string };

export function SettingsFields({
  values,
  onChange,
  cap,
  passwordLabel,
  passwordRequired,
  connection = true,
}: {
  values: SettingsValues & { password: string };
  onChange: (name: string, value: string) => void;
  cap: number;
  passwordLabel: string;
  passwordRequired: boolean;
  /** False for Microsoft 365: servers, login and password come from "Connect with Microsoft". */
  connection?: boolean;
}) {
  const t = useTranslations("mailboxes.fields");
  const bind = (name: keyof typeof values) => ({ name, value: values[name], onChange: (e: { target: { value: string } }) => onChange(name, e.target.value) });
  return (
    <div className="grid gap-4">
      <div className="grid items-start gap-4 sm:grid-cols-2">
        <Field id="displayName" label={t("displayName")} help={t("displayNameHelp")} required maxLength={100} {...bind("displayName")} />
        {connection && <Field id="username" label={t("username")} required maxLength={254} autoComplete="off" {...bind("username")} />}
      </div>
      {connection && (
        <>
          <Field id="password" type="password" label={passwordLabel} required={passwordRequired} maxLength={512} autoComplete="new-password" {...bind("password")} />
          <div className="grid items-start gap-4 sm:grid-cols-[1fr_8rem]">
            <Field id="smtpHost" label={t("smtpHost")} required maxLength={253} {...bind("smtpHost")} />
            <Field id="smtpPort" type="number" inputMode="numeric" label={t("smtpPort")} help={t("smtpPortHelp")} required {...bind("smtpPort")} />
          </div>
          <div className="grid items-start gap-4 sm:grid-cols-[1fr_8rem]">
            <Field id="imapHost" label={t("imapHost")} required maxLength={253} {...bind("imapHost")} />
            <Field id="imapPort" type="number" inputMode="numeric" label={t("imapPort")} help={t("imapPortHelp")} required {...bind("imapPort")} />
          </div>
        </>
      )}
      <div className="grid items-start gap-4 sm:grid-cols-2">
        <Field id="dailyLimit" type="number" inputMode="numeric" min={1} max={cap} label={t("dailyLimit")} help={t("dailyLimitHelp", { cap })} required {...bind("dailyLimit")} />
        <Field id="minIntervalMinutes" type="number" inputMode="numeric" min={1} max={120} label={t("minInterval")} required {...bind("minIntervalMinutes")} />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="signature">{t("signature")}</Label>
        <textarea
          id="signature"
          rows={4}
          maxLength={2000}
          aria-describedby="signature-help"
          className="rounded-md border border-input bg-field px-3 py-2 text-sm"
          {...bind("signature")}
        />
        <p id="signature-help" className="text-xs text-muted-foreground">
          {t("signatureHelp")}
        </p>
      </div>
    </div>
  );
}
