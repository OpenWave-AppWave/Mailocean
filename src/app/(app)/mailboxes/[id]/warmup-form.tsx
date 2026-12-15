"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { type FormEvent, useState, useTransition } from "react";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { Button } from "@/components/ui/button";
import { setWarmupAction } from "../actions";

export function WarmupForm({ id, initial }: { id: string; initial: { enabled: boolean; dailyMax: number; replyRate: number } }) {
  const t = useTranslations("mailboxes.warmup");
  const router = useRouter();
  const [values, setValues] = useState({ enabled: initial.enabled, dailyMax: String(initial.dailyMax), replyRate: String(initial.replyRate) });
  const [message, setMessage] = useState<{ error?: string; success?: string }>({});
  const [pending, startTransition] = useTransition();

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    startTransition(async () => {
      setMessage({});
      const result = await setWarmupAction(id, values);
      if (!result.ok) {
        const known = ["invalid_warmup", "warmup_unverified", "mailbox_unavailable", "rate_limited"];
        return setMessage({ error: t(`errors.${known.includes(result.error) ? result.error : "generic"}`) });
      }
      setMessage({ success: "queued" in result && result.queued && !initial.enabled ? t("queued") : t("saved") });
      router.refresh();
    });
  }

  return (
    <form onSubmit={save} className="grid gap-4">
      <label className="flex items-center gap-2 text-sm font-medium">
        <input
          type="checkbox"
          checked={values.enabled}
          onChange={(e) => setValues({ ...values, enabled: e.target.checked })}
          className="size-4 accent-[var(--brand-ink)]"
        />
        {t("enable")}
      </label>
      <div className="grid items-start gap-4 sm:grid-cols-2">
        <Field
          id="warmup-daily-max"
          label={t("dailyMax")}
          help={t("dailyMaxHelp")}
          type="number"
          inputMode="numeric"
          min={5}
          max={40}
          required
          value={values.dailyMax}
          onChange={(e) => setValues({ ...values, dailyMax: e.target.value })}
        />
        <Field
          id="warmup-reply-rate"
          label={t("replyRate")}
          help={t("replyRateHelp")}
          type="number"
          inputMode="numeric"
          min={0}
          max={50}
          required
          value={values.replyRate}
          onChange={(e) => setValues({ ...values, replyRate: e.target.value })}
        />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button pending={pending} type="submit">
          {pending ? t("saving") : t("save")}
        </Button>
        {(message.error || message.success) && <FormMessage error={message.error} success={message.success} />}
      </div>
    </form>
  );
}
