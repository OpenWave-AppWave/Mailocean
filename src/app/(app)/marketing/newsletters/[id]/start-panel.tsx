"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { useState, useTransition } from "react";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { OwnPasswordField } from "@/components/own-password-field";
import { SegmentedControl } from "@/components/segmented-control";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { useErrorText } from "@/lib/error-text";
import type { newsletterReadiness } from "@/lib/mailing/newsletters";
import { startNewsletterAction } from "../actions";

export type Readiness = NonNullable<Awaited<ReturnType<typeof newsletterReadiness>>>;
const ON_BRAND_PAGE = ["sender", "senderStopped", "returns", "dns", "footer", "brandStopped"];

/** The last step: who gets it, from whom and when, confirmed with the member's own password. */
export function StartPanel({ id, brandId, readiness, unsaved }: { id: string; brandId: string; readiness: Readiness; unsaved: boolean }) {
  const t = useTranslations("marketing.newsletters.start");
  const errorText = useErrorText("marketing");
  const toast = useToast();
  const [when, setWhen] = useState<"now" | "later">("now");
  const [at, setAt] = useState("");
  const [own, setOwn] = useState("");
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const { missing, recipients, savedAt, sender, perMinute, dailyLimit } = readiness;
  const days = Math.ceil(recipients / dailyLimit);
  const minutes = Math.ceil(recipients / perMinute);
  return (
    <section aria-labelledby="start-title" className="surface-panel grid gap-4 p-5">
      <h2 id="start-title" className="text-base font-medium">
        {t("title")}
      </h2>
      {missing.length > 0 ? (
        <Missing missing={missing} brandId={brandId} />
      ) : (
        <form
          method="post"
          className="grid max-w-prose gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            start(async () => {
              setError(undefined);
              const result = await startNewsletterAction(id, { recipients, savedAt, at: when === "later" ? at : "" }, own);
              setOwn("");
              if (!result.ok) return setError(errorText(result.error));
              toast({ title: t(when === "later" ? "scheduled" : "started") });
            });
          }}
        >
          <p className="text-sm">{t.rich("summary", { count: recipients, sender: sender ?? "", b: (chunks) => <strong className="font-medium">{chunks}</strong> })}</p>
          <p className="text-sm text-text-secondary">
            {days > 1 ? t("takesDays", { days, limit: dailyLimit }) : t("takesMinutes", { minutes })} {t("portions")}
          </p>
          <SegmentedControl label={t("when")} value={when} onValueChange={(value) => setWhen(value as "now" | "later")} items={(["now", "later"] as const).map((value) => ({ value, label: t(value) }))} />
          {when === "later" && <Field id="start-at" type="datetime-local" label={t("at")} help={t("atHelp")} required value={at} onChange={(e) => setAt(e.target.value)} className="w-56" />}
          <div className="max-w-md">
            <OwnPasswordField id="start-own-password" value={own} onChange={setOwn} />
          </div>
          <div className="grid gap-2">
            <div>
              <Button type="submit" pending={pending} disabled={unsaved}>
                {t(when === "later" ? "schedule" : "send", { count: recipients })}
              </Button>
            </div>
            {unsaved && <p className="text-sm text-text-secondary">{t("saveFirst")}</p>}
          </div>
          <FormMessage error={error} />
        </form>
      )}
    </section>
  );
}

/** What to do before anything can go out, with a link to where. */
export function Missing({ missing, brandId }: { missing: string[]; brandId: string }) {
  const t = useTranslations("marketing.newsletters.start");
  return (
    <div className="grid gap-2 text-sm">
      <p>{t("notReady")}</p>
      <ul className="grid list-disc gap-1.5 pl-5">
        {missing.map((what) => (
          <li key={what}>
            {t(`missing.${what}`)}{" "}
            {ON_BRAND_PAGE.includes(what) && (
              <Link href={`/marketing/brands/${brandId}`} className="underline underline-offset-2">
                {t("toBrand")}
              </Link>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
