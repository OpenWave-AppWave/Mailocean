"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { useErrorText } from "@/lib/error-text";
import { createNewsletterAction } from "./actions";

export function NewNewsletter({ templates }: { templates: { id: string; name: string; brand: string }[] }) {
  const t = useTranslations("marketing.newsletters");
  const errorText = useErrorText("marketing");
  const router = useRouter();
  const [template, setTemplate] = useState(templates[0].id);
  const [name, setName] = useState("");
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  return (
    <section aria-labelledby="new-newsletter" className="grid max-w-prose gap-3">
      <div className="grid gap-1">
        <h2 id="new-newsletter" className="text-base font-medium">
          {t("new")}
        </h2>
        <p className="text-sm text-text-secondary">{t("newHelp")}</p>
      </div>
      <form
        method="post"
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            setError(undefined);
            const result = await createNewsletterAction({ templateId: template }, name);
            if (!result.ok) return setError(errorText(result.error));
            router.push(`/marketing/newsletters/${result.id}`);
          });
        }}
      >
        <div className="grid items-start gap-4 @md/main:grid-cols-2">
          <Field id="newsletter-name" label={t("name")} placeholder={t("nameExample")} required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
          <div className="grid gap-1.5">
            <Label htmlFor="newsletter-template">{t("template")}</Label>
            <Select id="newsletter-template" value={template} onValueChange={setTemplate} options={templates.map((one) => ({ value: one.id, label: `${one.brand}: ${one.name}` }))} />
          </div>
        </div>
        <div>
          <Button type="submit" pending={pending}>
            {t("create")}
          </Button>
        </div>
        <FormMessage error={error} />
      </form>
    </section>
  );
}
