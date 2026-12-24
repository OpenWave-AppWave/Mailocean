"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import type { BrandLook } from "@/db/schema";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { OwnPasswordField } from "@/components/own-password-field";
import { Textarea } from "@/components/textarea";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { useErrorText } from "@/lib/error-text";
import { BRAND_FONTS, domainsIn, hardToRead } from "@/lib/mailing/brand-look";
import { type BrandFormInput, saveBrandAction } from "../actions";

const COLOURS = ["background", "surface", "text", "accent", "buttonText"] as const;
const HEX = /^#[0-9a-f]{6}$/i;
type Logo = { id: string; name: string; alt: string | null };

export function BrandForm({ brandId, initial, logos }: { brandId: string | null; initial: BrandFormInput; logos: Logo[] }) {
  const t = useTranslations("marketing.brands");
  const tc = useTranslations("common");
  const errorText = useErrorText("marketing");
  const router = useRouter();
  const toast = useToast();
  const [values, setValues] = useState(initial);
  const [own, setOwn] = useState("");
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  // The server decides the same from what is stored.
  const saved = domainsIn(initial.linkDomains);
  const hostOf = (url: string) => (URL.canParse(url.trim()) ? new URL(url.trim()).hostname : "");
  const site = hostOf(values.website);
  const moved = Boolean(site) && site !== hostOf(initial.website) && !saved.includes(site);
  const asks = brandId !== null && (moved || domainsIn(values.linkDomains).some((domain) => !saved.includes(domain)));
  const set = (key: Exclude<keyof BrandFormInput, "look" | "locale">) => (e: { target: { value: string } }) => setValues({ ...values, [key]: e.target.value });
  const setLook = (change: Partial<BrandFormInput["look"]>) => setValues({ ...values, look: { ...values.look, ...change } });
  // While a colour is being typed the sample keeps the last whole one.
  const [shown, setShown] = useState(initial.look);
  const complete = COLOURS.every((c) => HEX.test(values.look[c]));
  if (complete && values.look !== shown) setShown(values.look);
  const look = { ...shown, radius: Number(shown.radius) || 0 } as BrandLook;
  const hard = hardToRead(look);
  const logo = logos.find((l) => l.id === values.logoId);

  return (
    <form
      method="post"
      className="grid gap-10"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          setError(undefined);
          const result = await saveBrandAction(brandId, values, asks ? own : "");
          setOwn("");
          if (!result.ok) return setError("field" in result && t.has(`fields.${result.field}`) ? t("invalid", { field: t(`fields.${result.field}`) }) : errorText(result.error));
          toast({ title: t("saved") });
          if (brandId === null) router.push(`/marketing/brands/${result.id}`);
        });
      }}
    >
      <section aria-labelledby="brand-basics" className="surface-panel grid gap-4 p-5">
        <h2 id="brand-basics" className="text-base font-medium">
          {t("basics")}
        </h2>
        <div className="grid items-start gap-4 @xl/main:grid-cols-2">
          <Field id="brand-name" label={t("fields.name")} required maxLength={80} value={values.name} onChange={set("name")} />
          <Field id="brand-website" type="url" label={t("fields.website")} placeholder="https://" maxLength={500} value={values.website} onChange={set("website")} />
          <div className="grid gap-1.5">
            <Label htmlFor="brand-locale">{t("fields.locale")}</Label>
            <Select id="brand-locale" value={values.locale} onValueChange={(locale) => setValues({ ...values, locale: locale as "pl" | "en" })} options={["pl", "en"].map((l) => ({ value: l, label: t(`locales.${l}`) }))} aria-describedby="brand-locale-help" />
            <p id="brand-locale-help" className="text-xs text-muted-foreground">
              {t("localeHelp")}
            </p>
          </div>
        </div>
      </section>

      <section aria-labelledby="brand-look" className="surface-panel grid gap-5 p-5 @3xl/main:grid-cols-2">
        <div className="grid content-start gap-4">
          <h2 id="brand-look" className="text-base font-medium">
            {t("look")}
          </h2>
          <div className="grid gap-1.5">
            <Label htmlFor="brand-logo">{t("fields.logoId")}</Label>
            <Select id="brand-logo" value={values.logoId} onValueChange={(logoId) => setValues({ ...values, logoId })} options={[{ value: "", label: t("noLogo") }, ...logos.map((l) => ({ value: l.id, label: l.name }))]} aria-describedby="brand-logo-help" />
            <p id="brand-logo-help" className="text-xs text-muted-foreground">
              {t.rich("logoHelp", { link: (chunks) => <Link href="/campaigns/media" className="text-foreground underline underline-offset-2">{chunks}</Link> })}
            </p>
          </div>
          <div className="grid gap-4 @md/main:grid-cols-2">
            {COLOURS.map((c) => (
              <div key={c} className="flex items-end gap-2">
                <div className="min-w-0 flex-1">
                  <Field id={`brand-${c}`} label={t(`fields.${c}`)} required maxLength={7} spellCheck={false} className="font-mono" value={values.look[c]} onChange={(e) => setLook({ [c]: e.target.value })} />
                </div>
                <input type="color" aria-label={t("pick", { field: t(`fields.${c}`) })} className="h-8 w-10 shrink-0 cursor-pointer rounded-sm bg-transparent p-0 [&::-webkit-color-swatch-wrapper]:p-0" value={shown[c]} onChange={(e) => setLook({ [c]: e.target.value })} />
              </div>
            ))}
            <Field id="brand-radius" type="number" inputMode="numeric" min={0} max={24} label={t("fields.radius")} required value={String(values.look.radius)} onChange={(e) => setLook({ radius: e.target.value })} />
            <div className="grid content-start gap-1.5">
              <Label htmlFor="brand-font">{t("fields.font")}</Label>
              <Select id="brand-font" value={values.look.font} onValueChange={(font) => setLook({ font: font as keyof typeof BRAND_FONTS })} options={Object.entries(BRAND_FONTS).map(([value, stack]) => ({ value, text: t(`fonts.${value}`), label: <span style={{ fontFamily: stack }}>{t(`fonts.${value}`)}</span> }))} />
            </div>
          </div>
        </div>
        <div className="grid content-start gap-3">
          <Sample look={look} logo={logo} name={values.name || t("fields.name")} />
          {(hard.text || hard.button) && (
            <p role="status" className="bg-warning/10 px-3 py-2 text-sm text-warning">
              {hard.text && t("hardText")} {hard.button && t("hardButton")}
            </p>
          )}
        </div>
      </section>

      <section aria-labelledby="brand-footer" className="surface-panel grid gap-4 p-5">
        <div className="grid gap-1">
          <h2 id="brand-footer" className="text-base font-medium">
            {t("footer")}
          </h2>
          <p className="max-w-prose text-sm text-text-secondary">{t("footerHelp")}</p>
        </div>
        <div className="grid items-start gap-4 @xl/main:grid-cols-2">
          <Field id="brand-company" label={t("fields.company")} maxLength={200} value={values.company} onChange={set("company")} autoComplete="organization" />
          <Field id="brand-privacy" type="url" label={t("fields.privacyUrl")} help={t("privacyHelp")} placeholder="https://" maxLength={500} value={values.privacyUrl} onChange={set("privacyUrl")} />
          <Textarea id="brand-address" label={t("fields.address")} rows={3} maxLength={300} value={values.address} onChange={set("address")} />
          <Textarea id="brand-domains" label={t("fields.linkDomains")} help={t("linkDomainsHelp")} rows={3} maxLength={3000} spellCheck={false} value={values.linkDomains} onChange={set("linkDomains")} />
        </div>
        {asks && (
          <div className="grid gap-2">
            <p className="max-w-prose text-sm text-text-secondary">{t("domainsProof")}</p>
            <OwnPasswordField id="brand-own-password" value={own} onChange={setOwn} />
          </div>
        )}
      </section>

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" pending={pending}>
          {pending ? tc("saving") : tc("save")}
        </Button>
        <FormMessage error={error} />
      </div>
    </form>
  );
}

/** What a mail looks like in these colours. It shows what readers get, so it does not follow the panel's theme. */
function Sample({ look, logo, name }: { look: BrandLook; logo: Logo | undefined; name: string }) {
  const t = useTranslations("marketing.brands");
  return (
    <figure className="grid gap-2">
      <figcaption className="text-sm font-medium">{t("sample.title")}</figcaption>
      <div className="p-5 shadow-[inset_0_0_0_1px_var(--border)] [color-scheme:light]" style={{ background: look.background, fontFamily: BRAND_FONTS[look.font as keyof typeof BRAND_FONTS] }}>
        <div className="grid gap-4 p-6 text-sm" style={{ background: look.surface, color: look.text, borderRadius: look.radius }}>
          {logo ? (
            // eslint-disable-next-line @next/next/no-img-element -- a mail's logo at its own size, as mail programs show it
            <img src={`/api/media/${logo.id}`} alt={logo.alt ?? ""} className="max-h-10 max-w-40 justify-self-start" />
          ) : (
            <p className="text-base font-bold [overflow-wrap:anywhere]">{name}</p>
          )}
          <p className="text-2xl leading-tight font-bold">{t("sample.heading")}</p>
          <p className="leading-relaxed">{t("sample.text")}</p>
          <span className="justify-self-start px-5 py-2.5 font-bold" style={{ background: look.accent, color: look.buttonText, borderRadius: look.radius }}>
            {t("sample.button")}
          </span>
        </div>
      </div>
    </figure>
  );
}
