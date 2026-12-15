"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { bulkMailboxAction } from "@/app/(app)/mailboxes/actions";
import { Button } from "@/components/ui/button";

/** "Pause mailbox" next to an alert about it. */
export function PauseMailbox({ id, email }: { id: string; email: string }) {
  const t = useTranslations("stats.alerts");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <Button
      size="sm"
      variant="secondary"
      pending={pending}
      aria-label={t("pauseFor", { email })}
      onClick={() =>
        startTransition(async () => {
          await bulkMailboxAction({ ids: [id], action: "pause" });
          router.refresh();
        })
      }
    >
      {t("pause")}
    </Button>
  );
}
