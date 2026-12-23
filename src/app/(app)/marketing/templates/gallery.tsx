"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { FormMessage } from "@/components/form-message";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { useErrorText } from "@/lib/error-text";
import { READY_IDS, type ReadyId, readyTemplate } from "@/lib/mailing/ready-templates";
import { fill, type RenderBrand, renderMail, UNSUBSCRIBE } from "@/lib/mailing/render";
import { createTemplateAction } from "./actions";

type Brand = RenderBrand & { id: string };

export function Gallery({ brands }: { brands: Brand[] }) {
  const t = useTranslations("marketing.templates");
  const errorText = useErrorText("marketing");
  const router = useRouter();
  const [chosen, setChosen] = useState(brands[0].id);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState<ReadyId | null>(null);
  const [pending, start] = useTransition();
  const brand = brands.find((b) => b.id === chosen) ?? brands[0];
  return (
    <section aria-labelledby="ready-title" className="grid gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="grid gap-1">
          <h2 id="ready-title" className="text-base font-medium">
            {t("start")}
          </h2>
          <p className="max-w-prose text-sm text-text-secondary">{t("startHelp")}</p>
        </div>
        {brands.length > 1 && (
          <div className="grid gap-1.5">
            <Label htmlFor="ready-brand">{t("brand")}</Label>
            <Select id="ready-brand" className="w-56" value={brand.id} onValueChange={setChosen} options={brands.map((b) => ({ value: b.id, label: b.name }))} />
          </div>
        )}
      </div>
      <FormMessage error={error} />
      <ul className="grid gap-4 @md/main:grid-cols-2 @3xl/main:grid-cols-3">
        {READY_IDS.map((id) => (
          <li key={id} className="group relative grid content-start gap-2">
            <Picture id={id} brand={brand} />
            <button
              type="button"
              disabled={pending}
              aria-busy={busy === id || undefined}
              aria-describedby={`ready-${id}`}
              // The whole card is the target; its frame takes no clicks of its own.
              className="text-left text-sm font-medium underline-offset-2 group-hover:underline after:absolute after:inset-0 after:content-[''] disabled:cursor-progress"
              onClick={() => {
                setBusy(id);
                start(async () => {
                  setError(undefined);
                  const result = await createTemplateAction({ brandId: brand.id, ready: id });
                  setBusy(null);
                  if (!result.ok) return setError(errorText(result.error));
                  router.push(`/marketing/templates/${result.id}`);
                });
              }}
            >
              {t(`ready.${id}`)}
            </button>
            <p id={`ready-${id}`} className="text-xs text-text-secondary">
              {t(`readyHelp.${id}`)}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The template itself, made small: always in step with what it will look like. */
function Picture({ id, brand }: { id: ReadyId; brand: Brand }) {
  const html = useMemo(() => {
    const { content, stream, values = [] } = readyTemplate(id, brand.locale, brand.website ?? "https://example.com");
    const made = renderMail({ ...content, brand, stream, imageUrl: (image) => `/api/media/${image}` });
    return fill(made.html, new Map([["firstName", "Anna"], [UNSUBSCRIBE, "https://example.com"], ...values.map((v) => [v.name, v.example] as const)]), "html").out;
  }, [id, brand]);
  return (
    <div aria-hidden="true" className="@container h-56 overflow-hidden outline-1 -outline-offset-1 outline-border group-hover:outline-foreground" style={{ background: brand.look.background }}>
      <iframe title="" tabIndex={-1} sandbox="allow-same-origin" srcDoc={html} loading="lazy" className="pointer-events-none h-[40rem] w-[40rem] origin-top-left [color-scheme:light] [transform:scale(calc(100cqw/40rem))]" />
    </div>
  );
}
