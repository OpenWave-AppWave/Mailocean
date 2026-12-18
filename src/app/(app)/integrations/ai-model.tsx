"use client";

import { useErrorText } from "@/lib/error-text";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { FormMessage } from "@/components/form-message";
import { NativeSelect } from "@/components/native-select";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";

/** Picks the OpenAI model every AI feature uses; the server tests it before switching. */
export function AiModelForm({ current, models }: { current: string; models: string[] }) {
  const t = useTranslations("integrations.model");
  const router = useRouter();
  const [model, setModel] = useState(current);
  const [message, setMessage] = useState<{ error?: string; success?: string }>({});
  const errorText = useErrorText("integrations.model");
  const [pending, startTransition] = useLongTask();
  // The current model stays selectable even when the account no longer lists it.
  const options = models.includes(current) ? models : [current, ...models];

  return (
    <form
      className="grid gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        startTransition(async () => {
          setMessage({});
          const result = await runLong("saveModel", model);
          if (!result.ok) return setMessage({ error: errorText(result.error) });
          setMessage({ success: t("saved", { model }) });
          router.refresh();
        });
      }}
    >
      <div className="flex flex-wrap items-end gap-2">
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor="ai-model">{t("label")}</Label>
          <NativeSelect id="ai-model" value={model} onChange={(e) => setModel(e.target.value)} className="min-w-[min(16rem,100%)]">
            {options.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </NativeSelect>
        </div>
        <Button type="submit" pending={pending} disabled={model === current}>
          {t("save")}
        </Button>
      </div>
      <FormMessage error={message.error} success={message.success} />
    </form>
  );
}
