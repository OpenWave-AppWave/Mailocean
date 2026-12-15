"use client";

import { TriangleAlert } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { RailTip } from "@/components/nav-links";
import type { SendingMeter } from "@/lib/nav-stats";

/** "Today 34 / 120 from 4 mailboxes", and a link to the mailboxes when some stopped on their own. */
export function SendingMeterView({ meter, collapsed = false }: { meter: SendingMeter; collapsed?: boolean }) {
  const t = useTranslations("nav.meter");
  const issues = meter.autoPaused + meter.broken;
  const summary = t("summary", { sent: meter.sent, limit: meter.limit, count: meter.working });
  const share = meter.limit ? Math.min(100, (meter.sent / meter.limit) * 100) : 0;

  if (collapsed)
    return (
      <RailTip
        label={
          <>
            {summary}
            {issues > 0 && <span className="block text-destructive">{t("issues", { count: issues })}</span>}
          </>
        }
      >
        <Link href="/mailboxes" className="relative grid size-10 place-items-center rounded-md transition-colors duration-[120ms] hover:bg-accent">
          {/* The day's share as a ring: figures do not fit the rail. */}
          <svg viewBox="0 0 24 24" aria-hidden="true" className="size-6 -rotate-90">
            <circle cx="12" cy="12" r="9" fill="none" strokeWidth="3" className="stroke-border" />
            <circle cx="12" cy="12" r="9" fill="none" strokeWidth="3" pathLength={100} strokeDasharray={`${share} 100`} className="stroke-brand-ink" />
          </svg>
          <span className="sr-only">
            {summary}
            {issues > 0 && ` ${t("issues", { count: issues })}`}
          </span>
          {issues > 0 && <span aria-hidden="true" className="absolute top-1 right-1 size-2 rounded-full bg-destructive" />}
        </Link>
      </RailTip>
    );

  return (
    <div className="grid gap-1.5 px-3">
      <p className="flex items-baseline justify-between gap-2 text-xs">
        <span className="font-medium text-text-secondary">{t("today")}</span>
        <span className="text-sm font-semibold text-foreground tabular-nums">
          {meter.sent} / {meter.limit}
        </span>
      </p>
      <span aria-hidden="true" className="block h-1 overflow-hidden rounded-full bg-border">
        <span className="block h-full rounded-full bg-brand-ink" style={{ width: `${share}%` }} />
      </span>
      <p className="text-xs text-muted-foreground">{t("from", { count: meter.working })}</p>
      {issues > 0 && (
        <Link href="/mailboxes" className="flex items-center gap-1.5 text-xs font-medium text-destructive underline-offset-2 hover:underline">
          <TriangleAlert className="size-3.5 shrink-0" aria-hidden="true" />
          {t("issues", { count: issues })}
        </Link>
      )}
    </div>
  );
}
