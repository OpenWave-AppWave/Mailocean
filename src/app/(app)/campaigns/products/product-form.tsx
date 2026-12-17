"use client";

import { useTranslations } from "next-intl";
import { useErrorText } from "@/lib/error-text";
import { useRouter } from "next/navigation";
import { type FormEvent, useState, useTransition } from "react";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { Textarea } from "@/components/textarea";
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
import { Button } from "@/components/ui/button";
import { deleteProductAction, type ProductFormInput, saveProductAction } from "../actions";

export function ProductForm({ productId, initial }: { productId: string | null; initial: ProductFormInput }) {
  const t = useTranslations();
  const errorText = useErrorText("campaigns");
  const router = useRouter();
  const [values, setValues] = useState(initial);
  const [message, setMessage] = useState<{ error?: string; success?: string }>({});
  const [pending, startTransition] = useTransition();

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    startTransition(async () => {
      setMessage({});
      const result = await saveProductAction(productId, values);
      if (!result.ok) return setMessage({ error: errorText(result.error) });
      if (productId === null) return router.push("/campaigns/products");
      setMessage({ success: t("campaigns.saved") });
    });
  }

  return (
    <div className="grid gap-4">
      <form onSubmit={save} className="grid gap-4">
        <Field id="product-name" label={t("campaigns.products.name")} required maxLength={100} value={values.name} onChange={(e) => setValues({ ...values, name: e.target.value })} />
        <Textarea
          id="product-description"
          label={t("campaigns.products.description")}
          help={t("campaigns.products.descriptionHelp")}
          rows={5}
          maxLength={4000}
          value={values.description}
          onChange={(e) => setValues({ ...values, description: e.target.value })}
        />
        <Textarea
          id="product-benefits"
          label={t("campaigns.products.benefits")}
          rows={3}
          maxLength={2000}
          value={values.benefits ?? ""}
          onChange={(e) => setValues({ ...values, benefits: e.target.value })}
        />
        <Textarea
          id="product-lead-magnet"
          label={t("campaigns.products.leadMagnet")}
          help={t("campaigns.products.leadMagnetHelp")}
          rows={3}
          maxLength={2000}
          value={values.leadMagnet ?? ""}
          onChange={(e) => setValues({ ...values, leadMagnet: e.target.value })}
        />
        <Textarea
          id="product-proof"
          label={t("campaigns.products.proof")}
          help={t("campaigns.products.proofHelp")}
          rows={3}
          maxLength={2000}
          value={values.proof ?? ""}
          onChange={(e) => setValues({ ...values, proof: e.target.value })}
        />
        <Field id="product-url" type="url" label={t("campaigns.products.url")} maxLength={500} value={values.url ?? ""} onChange={(e) => setValues({ ...values, url: e.target.value })} />
        <div className="flex flex-wrap items-center gap-3">
          <Button pending={pending} type="submit">
            {pending ? t("common.saving") : t("common.save")}
          </Button>
          <FormMessage error={message.error} success={message.success} />
        </div>
      </form>
      {productId && (
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button variant="ghost" className="justify-self-start text-destructive">
              {t("campaigns.products.delete")}
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t("campaigns.products.deleteTitle", { name: initial.name })}</AlertDialogTitle>
              <AlertDialogDescription>{t("campaigns.products.deleteBody")}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                onClick={() =>
                  startTransition(async () => {
                    await deleteProductAction(productId);
                    router.push("/campaigns/products");
                  })
                }
              >
                {t("campaigns.products.delete")}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </div>
  );
}
