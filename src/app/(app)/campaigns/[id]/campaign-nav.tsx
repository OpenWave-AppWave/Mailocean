"use client";

import { cn } from "cn";
import { ArrowLeft, ArrowRight, Check, CircleAlert, Settings, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { MorphName } from "@/components/morph-name";
import Link from "next/link";
import { useSelectedLayoutSegment } from "next/navigation";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { LaunchControls } from "./campaign-forms";
import { STEPS, type StepName } from "./steps";

type Item = { key: string; ok: boolean; required: boolean; params?: Record<string, string | number>; href: string };
type Status = "draft" | "active" | "paused";

/** After a link to a field: focus it once the page shows it (another step may still be loading). */
function focusTarget(href: string) {
  const id = href.split("#")[1];
  if (!id) return;
  let tries = 0;
  const attempt = () => {
    const target = document.getElementById(id);
    const field = target?.matches("input, textarea, select") ? target : target?.querySelector<HTMLElement>("input, textarea, select, button");
    if (target) {
      target.scrollIntoView({ block: "center" });
      field?.focus({ preventScroll: true });
    } else if (++tries < 40) setTimeout(attempt, 50);
  };
  attempt();
}

function ItemIcon({ item }: { item: Item }) {
  const Icon = item.ok ? Check : item.required ? X : CircleAlert;
  return <Icon aria-hidden="true" className={cn("mt-0.5 size-4 shrink-0", item.ok ? "text-success" : item.required ? "text-destructive" : "text-warning")} />;
}

/** The readiness checklist; open items link to the step or tab and field that fixes them. */
export function ReadinessList({ items }: { items: Item[] }) {
  const t = useTranslations("campaigns.readiness");
  return (
    <ul className="grid gap-1.5 text-sm">
      {items.map((item) => (
        <li key={`${item.key}-${item.params?.name ?? ""}`} className="flex items-start gap-2">
          <ItemIcon item={item} />
          <span>
            <span className="sr-only">{item.ok ? t("done") : item.required ? t("missing") : t("warning")}: </span>
            {item.ok ? (
              t(`items.${item.key}`, item.params ?? {})
            ) : (
              <Link href={item.href} className="underline underline-offset-2 hover:text-foreground" onClick={() => focusTarget(item.href)}>
                {t(`items.${item.key}`, item.params ?? {})}
              </Link>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Sticky campaign header: name, status, readiness with what is missing, and launch or pause. */
export function CampaignHeader({
  id,
  name,
  status,
  readiness,
}: {
  id: string;
  name: string;
  status: Status;
  readiness: { ready: boolean; done: number; total: number; items: Item[] };
}) {
  const t = useTranslations("campaigns");
  const open = readiness.items.filter((i) => !i.ok);
  // A chosen item moves focus to its field once the menu has closed (the open menu keeps focus inside).
  const chosen = useRef<string | null>(null);
  return (
    <header data-campaign-header className="glass-float sticky top-16 z-20 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg px-4 py-2.5">
      <h2 className="min-w-0 flex-1 basis-48 truncate text-base font-semibold">
        <MorphName name={`campaign-${id}`}>{name}</MorphName>
      </h2>
      <span className={cn("inline-flex items-center gap-2 text-sm", status === "active" ? "font-medium text-success" : "text-text-secondary")}>
        {status === "active" && (
          <span aria-hidden="true" className="relative inline-flex size-2">
            <span className="absolute inset-0 animate-live rounded-full bg-brand" />
            <span className="relative size-2 rounded-full bg-brand" />
          </span>
        )}
        {t(`status.${status}`)}
      </span>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" size="sm" variant="secondary">
            {readiness.ready ? <Check aria-hidden="true" className="text-success" /> : <CircleAlert aria-hidden="true" className="text-warning" />}
            <span>
              {t("header.readiness")} <span className="tabular-nums">{t("header.count", { done: readiness.done, total: readiness.total })}</span>
            </span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-80 max-w-[calc(100vw-2rem)]" onCloseAutoFocus={(event) => {
            if (!chosen.current) return;
            event.preventDefault();
            focusTarget(chosen.current);
            chosen.current = null;
          }}>
          <DropdownMenuLabel>{readiness.ready ? t("readiness.ready") : t("readiness.notReady")}</DropdownMenuLabel>
          {open.length === 0 && <p className="px-2 pb-2 text-sm text-text-secondary">{t("header.allDone")}</p>}
          {open.map((item) => (
            <DropdownMenuItem key={`${item.key}-${item.params?.name ?? ""}`} asChild className="items-start whitespace-normal">
              <Link
                href={item.href}
                onClick={() => {
                  chosen.current = item.href;
                }}
              >
                <ItemIcon item={item} />
                <span>
                  <span className="sr-only">{item.required ? t("readiness.missing") : t("readiness.warning")}: </span>
                  {t(`readiness.items.${item.key}`, item.params ?? {})}
                </span>
              </Link>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <LaunchControls campaignId={id} status={status} ready={readiness.ready} compact />
    </header>
  );
}

const STORAGE_EVENT = "mailocean:campaign-step";
const subscribe = (notify: () => void) => {
  window.addEventListener("storage", notify);
  window.addEventListener(STORAGE_EVENT, notify);
  return () => {
    window.removeEventListener("storage", notify);
    window.removeEventListener(STORAGE_EVENT, notify);
  };
};

/** The draft flow's stepper: done, current and to-do steps; a step opens once reached (remembered per browser). */
export function Stepper({ id, done }: { id: string; done: Partial<Record<StepName, boolean>> }) {
  const t = useTranslations("campaigns.nav");
  const segment = useSelectedLayoutSegment();
  const current = STEPS.indexOf(segment as StepName);
  const key = `mailocean:campaign-step:${id}`;
  const furthest = useSyncExternalStore(
    subscribe,
    () => Number(localStorage.getItem(key) ?? -1),
    () => -1,
  );
  useEffect(() => {
    if (current <= furthest) return;
    localStorage.setItem(key, String(current));
    window.dispatchEvent(new Event(STORAGE_EVENT));
  }, [current, furthest, key]);
  const reached = Math.max(furthest, current);

  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <nav aria-label={t("setup")}>
        <ol className="flex flex-wrap items-center gap-y-1">
          {STEPS.map((step, i) => {
            const state = i === current ? "current" : done[step] || (step === "schedule" && reached > i) ? "done" : "todo";
            const open = i !== current && (i <= reached || done[step]);
            const body = (
              <>
                <span
                  aria-hidden="true"
                  className={cn(
                    "flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-semibold tabular-nums",
                    state === "current" && "border-primary bg-primary text-primary-foreground",
                    state === "done" && "border-brand-ink text-brand-ink",
                    state === "todo" && "border-input text-muted-foreground",
                  )}
                >
                  {state === "done" ? <Check className="size-3.5" /> : i + 1}
                </span>
                <span className={cn(i !== current && "sr-only sm:not-sr-only")}>{t(step)}</span>
                <span className="sr-only">({t(`state.${state}`)})</span>
              </>
            );
            const style = "flex min-h-11 items-center gap-2 rounded-md px-2 text-sm font-medium md:min-h-9";
            return (
              <li key={step} className="flex items-center">
                {i > 0 && <span aria-hidden="true" className="h-px w-3 bg-input sm:w-6" />}
                {open ? (
                  <Link href={`/campaigns/${id}/${step}`} className={cn(style, "text-text-secondary hover:bg-accent hover:text-foreground")}>
                    {body}
                  </Link>
                ) : (
                  <span aria-current={i === current ? "step" : undefined} aria-disabled={i === current ? undefined : true} className={cn(style, i === current ? "text-foreground" : "text-muted-foreground")}>
                    {body}
                  </span>
                )}
              </li>
            );
          })}
        </ol>
      </nav>
      <Link
        href={`/campaigns/${id}/settings`}
        aria-current={segment === "settings" ? "page" : undefined}
        className="inline-flex min-h-11 items-center gap-2 rounded-md px-2 text-sm font-medium text-text-secondary hover:bg-accent hover:text-foreground aria-[current=page]:text-foreground md:min-h-9"
      >
        <Settings aria-hidden="true" className="size-4" />
        {t("settings")}
      </Link>
    </div>
  );
}

/** Back and Next under a step of the draft flow; leaving with unsaved changes asks first (save bar). */
export function StepNav({ id }: { id: string }) {
  const t = useTranslations("campaigns.nav");
  const index = STEPS.indexOf(useSelectedLayoutSegment() as StepName);
  if (index < 0) return null;
  const previous = STEPS[index - 1];
  const next = STEPS[index + 1];
  return (
    <nav aria-label={t("steps")} className="flex flex-wrap justify-between gap-3">
      {previous ? (
        <Button asChild variant="secondary">
          <Link href={`/campaigns/${id}/${previous}`}>
            <ArrowLeft aria-hidden="true" />
            {t("back", { step: t(previous) })}
          </Link>
        </Button>
      ) : (
        <span />
      )}
      {next && (
        <Button asChild>
          <Link href={`/campaigns/${id}/${next}`}>
            {t("next", { step: t(next) })}
            <ArrowRight aria-hidden="true" />
          </Link>
        </Button>
      )}
    </nav>
  );
}
