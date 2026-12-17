"use client";

import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { Button } from "@/components/ui/button";
import { updateDomainAction } from "../../mailboxes/actions";
import { errorText } from "../../mailboxes/error-text";

export function DomainControls({ id, dmarcReportEmail }: { id: string; dmarcReportEmail: string }) {
  const t = useTranslations();
  const router = useRouter();
  const [email, setEmail] = useState(dmarcReportEmail);
  const [message, setMessage] = useState<{ error?: string; success?: string }>({});
  const [pending, startTransition] = useLongTask();
  const run = (action: () => Promise<{ ok: boolean; error?: string }>, success?: string) =>
    startTransition(async () => {
      setMessage({});
      const result = await action();
      setMessage(result.ok ? { success } : { error: errorText(t, result.error ?? "generic") });
      if (result.ok) router.refresh();
    });

  return (
    <div className="grid gap-4">
      <Button pending={pending} variant="secondary" className="justify-self-start" onClick={() => run(() => runLong("checkDomain", id))}>
        {pending ? t("domains.checking") : t("domains.check")}
      </Button>
      <form
        className="flex flex-col gap-3 sm:flex-row sm:items-end"
        onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault();
          run(() => updateDomainAction(id, email), t("mailboxes.detail.saved"));
        }}
      >
        <div className="flex-1">
          <Field id="dmarc-email" type="email" maxLength={254} label={t("domains.dmarcEmail")} help={t("domains.dmarcEmailHelp")} value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <Button type="submit" disabled={pending}>
          {t("domains.save")}
        </Button>
      </form>
      <FormMessage error={message.error} success={message.success} />
    </div>
  );
}
