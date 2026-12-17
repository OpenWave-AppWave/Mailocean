"use client";

import { useTranslations } from "next-intl";
import { useErrorText } from "@/lib/error-text";
import { useRouter } from "next/navigation";
import { type FormEvent, useState, useTransition } from "react";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { NativeSelect } from "@/components/native-select";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { createCampaignAction } from "./actions";

export function NewCampaignForm({ products }: { products: { id: string; name: string }[] }) {
  const t = useTranslations();
  const errorText = useErrorText("campaigns");
  const router = useRouter();
  const [name, setName] = useState("");
  const [productId, setProductId] = useState("");
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    startTransition(async () => {
      const result = await createCampaignAction({ name, productId });
      if (!result.ok) return setError(errorText(result.error));
      router.push(`/campaigns/${result.id}`);
    });
  }

  return (
    <form onSubmit={submit} aria-labelledby="new-campaign" className="glass-dense grid gap-3 rounded-lg p-5">
      <h2 id="new-campaign" className="text-base font-semibold">
        {t("campaigns.new")}
      </h2>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <div className="flex-1">
          <Field id="campaign-name" label={t("campaigns.settings.name")} required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="campaign-product">{t("campaigns.settings.product")}</Label>
          <NativeSelect id="campaign-product" value={productId} onChange={(e) => setProductId(e.target.value)}>
            <option value="">{t("campaigns.settings.noProduct")}</option>
            {products.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </NativeSelect>
        </div>
        <Button type="submit" disabled={pending}>
          {t("campaigns.create")}
        </Button>
      </div>
      {error && <FormMessage error={error} />}
    </form>
  );
}
