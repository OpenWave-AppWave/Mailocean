"use client";

import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { useErrorText } from "@/lib/error-text";
import { allowAgainAction, eraseFromLogAction } from "./actions";

/** For somebody who asks to be forgotten and is no contact here. */
export function EraseAddress() {
  const t = useTranslations("marketing.log");
  const errorText = useErrorText("marketing");
  const toast = useToast();
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  return (
    <section aria-labelledby="erase-title" className="grid max-w-prose gap-3">
      <div className="grid gap-1">
        <h2 id="erase-title" className="text-base font-medium">
          {t("eraseTitle")}
        </h2>
        <p className="text-sm text-text-secondary">{t("eraseHelp")}</p>
      </div>
      <form
        method="post"
        className="grid justify-items-start gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            setError(undefined);
            const result = await eraseFromLogAction(email);
            if (!result.ok) return setError(errorText(result.error));
            setEmail("");
            toast({ title: t("erasedCount", { count: result.count }) });
          });
        }}
      >
        <div className="w-full max-w-80">
          <Field id="erase-email" type="email" label={t("eraseEmail")} required maxLength={254} autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <Button type="submit" variant="secondary" pending={pending}>
          {t("erase")}
        </Button>
        <FormMessage error={error} />
      </form>
    </section>
  );
}

/** Mail goes to an address again that refused it for good, when the person says that it works. */
export function AllowAgain({ id, address }: { id: string; address: string }) {
  const t = useTranslations("marketing.log");
  const errorText = useErrorText("marketing");
  const toast = useToast();
  const [pending, start] = useTransition();
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="-ml-2"
      pending={pending}
      aria-label={t("allowAgainFor", { address })}
      onClick={() =>
        start(async () => {
          const result = await allowAgainAction(id);
          toast(result.ok ? { title: t("allowed") } : { title: errorText(result.error), variant: "error" });
        })
      }
    >
      {t("allowAgain")}
    </Button>
  );
}
