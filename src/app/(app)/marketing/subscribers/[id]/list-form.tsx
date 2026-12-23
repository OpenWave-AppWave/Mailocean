"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { useState, useTransition } from "react";
import { CopyField } from "@/components/copy-field";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { Textarea } from "@/components/textarea";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { useErrorText } from "@/lib/error-text";
import { type ListFormInput, saveListAction } from "../actions";

const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const WORDS = {
  pl: { email: "Adres e-mail", firstName: "Imię", join: "Zapisz mnie" },
  en: { email: "Email address", firstName: "First name", join: "Sign me up" },
} as const;
/** Plain HTML that works on any site, in the brand's language. */
const snippet = (address: string, consent: string, locale: "pl" | "en") => `<form action="${escape(address)}/join" method="post">
  <label>${WORDS[locale].email} <input type="email" name="email" required maxlength="254" autocomplete="email"></label>
  <label>${WORDS[locale].firstName} <input name="firstName" maxlength="100" autocomplete="given-name"></label>
  <input name="nickname" hidden tabindex="-1" autocomplete="off">
  <label><input type="checkbox" name="consent" value="yes" required> ${escape(consent)}</label>
  <button type="submit">${WORDS[locale].join}</button>
</form>`;

/** The list's name, its public form and the code to put it on a site. */
export function ListForm({ id, initial, brandId, address, locale }: { id: string; initial: ListFormInput; brandId: string; address: string; locale: "pl" | "en" }) {
  const t = useTranslations("marketing.subscribers");
  const errorText = useErrorText("marketing");
  const toast = useToast();
  const [values, setValues] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  return (
    <section aria-labelledby="form-title" className="surface-panel grid gap-4 p-5">
      <div className="grid gap-1">
        <h2 id="form-title" className="text-base font-medium">
          {t("formSettings.title")}
        </h2>
        <p className="max-w-prose text-sm text-text-secondary">{t("formSettings.help")}</p>
      </div>
      <form
        method="post"
        className="grid max-w-prose gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            setError(undefined);
            const result = await saveListAction(id, values);
            if (!result.ok) return setError(errorText(result.error));
            setSaved(values);
            toast({ title: t("formSettings.saved") });
          });
        }}
      >
        <Field id="form-name" label={t("listName")} required maxLength={80} value={values.name} onChange={(e) => setValues({ ...values, name: e.target.value })} />
        <Field id="form-heading" label={t("formSettings.heading")} help={t("formSettings.headingHelp")} maxLength={120} value={values.formTitle} onChange={(e) => setValues({ ...values, formTitle: e.target.value })} />
        <Textarea id="form-text" label={t("formSettings.text")} rows={3} maxLength={1000} value={values.formText} onChange={(e) => setValues({ ...values, formText: e.target.value })} />
        <Textarea id="form-consent" label={t("formSettings.consent")} help={t("formSettings.consentHelp")} rows={4} maxLength={800} value={values.consentText} onChange={(e) => setValues({ ...values, consentText: e.target.value })} />
        <label className="flex min-h-8 items-center gap-2 text-sm pointer-coarse:min-h-11">
          <Checkbox checked={values.formEnabled} onChange={(e) => setValues({ ...values, formEnabled: e.target.checked })} />
          {t("formSettings.enabled")}
        </label>
        <p className="text-xs text-muted-foreground">
          {t.rich("formSettings.needs", { link: (chunks) => <Link href={`/marketing/brands/${brandId}`} className="text-foreground underline underline-offset-2">{chunks}</Link> })}
        </p>
        <div>
          <Button type="submit" pending={pending}>
            {t("formSettings.save")}
          </Button>
        </div>
        <FormMessage error={error} />
      </form>
      <div className="grid max-w-prose gap-4">
        <Copied value={id} label={t("formSettings.id")} />
        {saved.formEnabled && (
          <>
            <Copied value={address} label={t("formSettings.address")} />
            <Copied value={snippet(address, saved.consentText, locale)} label={t("formSettings.code")} help={t("formSettings.codeHelp")} />
          </>
        )}
      </div>
    </section>
  );
}

function Copied({ value, label, help }: { value: string; label: string; help?: string }) {
  return (
    <div className="grid gap-1">
      <p aria-hidden="true" className="text-sm font-medium">
        {label}
      </p>
      <CopyField value={value} label={label} />
      {help && <p className="text-xs text-muted-foreground">{help}</p>}
    </div>
  );
}
