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
import { createSeriesAction, type TriggerInput } from "./actions";
import { TriggerFields } from "./trigger-fields";

export function NewSeries({ brands, lists }: { brands: { id: string; name: string }[]; lists: { value: string; label: string; brandId: string }[] }) {
  const t = useTranslations("marketing.series");
  const errorText = useErrorText("marketing");
  const router = useRouter();
  const listsOf = (brandId: string) => lists.filter((list) => list.brandId === brandId);
  const [brand, setBrand] = useState(brands[0].id);
  const [name, setName] = useState("");
  const [on, setOn] = useState<TriggerInput>({ trigger: "subscribed", listId: listsOf(brands[0].id)[0]?.value ?? "" });
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  return (
    <section aria-labelledby="new-series" className="grid max-w-3xl gap-3">
      <h2 id="new-series" className="text-base font-medium">
        {t("new")}
      </h2>
      <form
        method="post"
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            setError(undefined);
            const result = await createSeriesAction(brand, name, on);
            if (!result.ok) return setError(errorText(result.error));
            router.push(`/marketing/series/${result.id}`);
          });
        }}
      >
        <div className="grid items-start gap-4 @md/main:grid-cols-2">
          <Field id="series-name" label={t("name")} placeholder={t("nameExample")} required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
          {brands.length > 1 && (
            <div className="grid gap-1.5">
              <Label htmlFor="series-brand">{t("brand")}</Label>
              <Select
                id="series-brand"
                value={brand}
                onValueChange={(chosen) => {
                  setBrand(chosen);
                  if (on.trigger === "subscribed") setOn({ trigger: "subscribed", listId: listsOf(chosen)[0]?.value ?? "" });
                }}
                options={brands.map((b) => ({ value: b.id, label: b.name }))}
              />
            </div>
          )}
        </div>
        <div className="grid items-start gap-4 @md/main:grid-cols-2">
          <TriggerFields id="new" lists={listsOf(brand)} value={on} onChange={setOn} />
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
