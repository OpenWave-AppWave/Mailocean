"use client";

import { useFormatter, useTranslations } from "next-intl";
import type { ComponentProps } from "react";
import { useRef, useState, useTransition } from "react";
import { resumePlanAction } from "@/app/(app)/resume-plan";
import { FormMessage } from "@/components/form-message";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import type { Seen } from "@/lib/db";
import type { Paused, ResumePlan } from "@/lib/resume-plan";

type Outcome = { ok: boolean; error?: string };
type Look = Pick<ComponentProps<typeof Button>, "size" | "variant">;

/**
 * Stops at the first press, without a question. Stopped, it stays where it was and only stops again (somebody may have
 * resumed since this page was made), and "Resume" comes beside it: a second press never starts the sending. `end`: the row is aligned to its end, so "Resume" goes before it.
 */
export function StopSwitch({ stopped, stopLabel, onStop, end = false, size, ...resume }: { stopped: boolean; stopLabel: string; onStop: () => Promise<unknown>; end?: boolean } & Omit<ComponentProps<typeof ResumeButton>, "variant">) {
  const [pending, start] = useTransition();
  const button = stopped && <ResumeButton key="resume" size={size} {...resume} />;
  return (
    <>
      {end && button}
      <Button key="stop" type="button" variant="secondary" size={size} pending={pending} className={stopped ? "text-text-secondary" : undefined} onClick={() => start(async () => void (await onStop()))}>
        {stopLabel}
      </Button>
      {!end && button}
    </>
  );
}

/**
 * Lets sending go on, after a question that says how many people wait and from when. The server resumes only the pause this
 * question was about (`seen`). `body`: a question without people, such as for the warm-up.
 */
export function ResumeButton({ label, ariaLabel, title, what, body, disabled, hint, errorText, onResume, size, variant }: { label: string; ariaLabel?: string; title: string; what?: Paused; body?: string; disabled?: boolean; /** Why it is disabled. */ hint?: string; errorText: (code: string) => string; onResume: (seen: Seen[]) => Promise<Outcome> } & Look) {
  const t = useTranslations("common");
  const format = useFormatter();
  const [open, setOpen] = useState(false);
  const [plan, setPlan] = useState<ResumePlan | null>(null);
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const opening = useRef(0);
  const ask = async (opened: boolean) => {
    setOpen(opened);
    const mine = ++opening.current;
    if (!opened) return;
    setError(undefined);
    setPlan(null);
    if (!what) return;
    const found = await resumePlanAction(what).catch(() => undefined);
    // An answer to a question that was closed meanwhile.
    if (mine !== opening.current) return;
    if (found) setPlan(found);
    else setError(errorText(found === null ? "changed_meanwhile" : "generic"));
  };
  const count = plan?.people ?? 0;
  // A campaign and a newsletter know who is next; behind the others something else may still hold people back.
  const upTo = what?.kind !== "campaign" && what?.kind !== "newsletter";
  return (
    <AlertDialog open={open} onOpenChange={(opened) => void ask(opened)}>
      <AlertDialogTrigger asChild>
        <Button type="button" size={size} variant={variant} disabled={disabled} title={hint} aria-label={ariaLabel}>
          {label}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription aria-live="polite">
            {body ?? (plan ? (count === 0 ? t("resume.nobody") : `${t(upTo ? "resume.upTo" : "resume.people", { count })} ${plan.from ? t("resume.from", { at: format.dateTime(plan.from, { dateStyle: "full", timeStyle: "short" }) }) : t("resume.now")}`) : error ? "" : t("resume.counting"))}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <FormMessage error={error} />
        <AlertDialogFooter>
          <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
          <Button
            type="button"
            pending={pending}
            disabled={error !== undefined || (body === undefined && !plan)}
            onClick={() =>
              start(async () => {
                const result = await onResume(plan?.seen ?? []);
                if (result.ok) setOpen(false);
                else setError(errorText(result.error ?? "generic"));
              })
            }
          >
            {label}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
