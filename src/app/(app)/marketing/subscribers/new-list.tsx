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
import { createListAction } from "./actions";

export function NewList({ brands, first }: { brands: { id: string; name: string }[]; first: boolean }) {
  const t = useTranslations("marketing.subscribers");
  const errorText = useErrorText("marketing");
  const router = useRouter();
  const [brand, setBrand] = useState(brands[0].id);
  const [name, setName] = useState("");
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  return (
    <section aria-labelledby="new-list" className="grid max-w-prose gap-3">
      <div className="grid gap-1">
        <h2 id="new-list" className="text-base font-medium">
          {t(first ? "firstList" : "newList")}
        </h2>
        <p className="text-sm text-text-secondary">{t("newListHelp")}</p>
      </div>
      <form
        method="post"
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            setError(undefined);
            const result = await createListAction(brand, name);
            if (!result.ok) return setError(errorText(result.error));
            router.push(`/marketing/subscribers/${result.id}`);
          });
        }}
      >
        <div className="grid items-start gap-4 @md/main:grid-cols-2">
          <Field id="list-name" label={t("listName")} placeholder={t("listExample")} required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
          {brands.length > 1 && (
            <div className="grid gap-1.5">
              <Label htmlFor="list-brand">{t("brand")}</Label>
              <Select id="list-brand" value={brand} onValueChange={setBrand} options={brands.map((b) => ({ value: b.id, label: b.name }))} />
            </div>
          )}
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
