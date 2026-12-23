"use client";

import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { FormMessage } from "@/components/form-message";
import { Button } from "@/components/ui/button";
import { unsubscribeAction } from "./actions";

export function UnsubscribeButton({ token, mail }: { token: string; mail: string | null }) {
  const t = useTranslations("unsubscribe");
  const [done, setDone] = useState<boolean | null>(null);
  const [pending, startTransition] = useTransition();
  if (done) return <FormMessage success={t("done")} />;
  return (
    <div className="grid gap-3">
      <Button className="justify-self-center" disabled={pending} onClick={() => startTransition(async () => setDone((await unsubscribeAction(token, mail)).ok))}>
        {t("button")}
      </Button>
      {done === false && <FormMessage error={t("invalid")} />}
    </div>
  );
}
