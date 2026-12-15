"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useId, useState } from "react";

type Point = { bucket: string; sent: number; replied: number; bounced: number };
const SERIES = [
  { key: "sent", color: "var(--chart-2)", swatch: "bg-chart-2" },
  { key: "replied", color: "var(--chart-1)", swatch: "bg-chart-1" },
  { key: "bounced", color: "var(--chart-5)", swatch: "bg-chart-5" },
] as const;
type Key = (typeof SERIES)[number]["key"];

/** Bars over time with series the reader switches on and off; the same numbers are in a table for screen readers. */
export function StatsChart({ points, weekly }: { points: Point[]; weekly: boolean }) {
  const t = useTranslations("stats");
  const format = useFormatter();
  const id = useId();
  const [shown, setShown] = useState<Record<Key, boolean>>({ sent: true, replied: true, bounced: false });
  const active = SERIES.filter((s) => shown[s.key]);
  const max = Math.max(1, ...points.flatMap((p) => active.map((s) => p[s.key])));
  const slot = 14;
  const height = 140;
  const bar = Math.max(2, (slot - 3) / Math.max(1, active.length));
  const label = (bucket: string) => format.dateTime(new Date(`${bucket}T12:00:00Z`), { day: "numeric", month: "short" });
  const ticks = [...new Set([0, Math.floor((points.length - 1) / 2), points.length - 1])];
  return (
    <figure className="grid gap-3">
      <figcaption className="flex flex-wrap items-center gap-2 text-xs">
        {SERIES.map((s) => (
          <button
            key={s.key}
            type="button"
            aria-pressed={shown[s.key]}
            onClick={() => setShown({ ...shown, [s.key]: !shown[s.key] })}
            className="inline-flex h-7 items-center gap-1.5 rounded-full border border-border px-2.5 font-medium text-text-secondary transition-colors duration-120 hover:text-foreground aria-pressed:border-transparent aria-pressed:bg-muted aria-pressed:text-foreground"
          >
            <span aria-hidden className={`size-2.5 rounded-sm ${s.swatch} ${shown[s.key] ? "" : "opacity-30"}`} />
            {t(`series.${s.key}`)}
          </button>
        ))}
        <span className="ml-auto text-text-secondary">{weekly ? t("byWeek") : t("byDay")}</span>
      </figcaption>
      <svg viewBox={`0 0 ${points.length * slot} ${height}`} preserveAspectRatio="none" className="h-44 w-full overflow-visible" aria-hidden>
        <defs>
          {/* Bars fade into the glass towards the baseline; the top stays at full strength for contrast. */}
          {SERIES.map((s) => (
            <linearGradient key={s.key} id={`${id}-${s.key}`} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" style={{ stopColor: s.color }} />
              <stop offset="1" style={{ stopColor: s.color, stopOpacity: 0.35 }} />
            </linearGradient>
          ))}
        </defs>
        {[0.25, 0.5, 0.75].map((f) => (
          <line key={f} x1={0} x2={points.length * slot} y1={height * f} y2={height * f} className="stroke-border" strokeWidth={1} strokeDasharray="2 4" vectorEffect="non-scaling-stroke" />
        ))}
        <line x1={0} x2={points.length * slot} y1={height - 0.5} y2={height - 0.5} className="stroke-border" strokeWidth={1} vectorEffect="non-scaling-stroke" />
        {points.map((p, i) => (
          <g key={p.bucket} className="group/bar">
            <title>{`${label(p.bucket)}: ${active.map((s) => `${t(`series.${s.key}`)} ${p[s.key]}`).join(", ")}`}</title>
            <rect x={i * slot} y={0} width={slot} height={height} rx={2} className="fill-transparent transition-colors duration-120 group-hover/bar:fill-accent" />
            <g className="origin-bottom animate-tide-rise [transform-box:fill-box]" style={{ animationDelay: `${Math.min(i * 10, 300)}ms` }}>
              {active.map((s, j) => {
                const h = (p[s.key] / max) * (height - 4);
                return <rect key={s.key} x={i * slot + 1.5 + j * bar} y={height - h} width={Math.max(1, bar - 1)} height={h} rx={1.5} fill={`url(#${id}-${s.key})`} />;
              })}
            </g>
          </g>
        ))}
      </svg>
      <div aria-hidden className="flex justify-between text-xs text-text-secondary tabular-nums">
        {ticks.map((i) => (
          <span key={i}>{label(points[i].bucket)}</span>
        ))}
      </div>
      <table className="sr-only">
        <caption>{t("overTime")}</caption>
        <thead>
          <tr>
            <th scope="col">{weekly ? t("week") : t("day")}</th>
            {SERIES.map((s) => (
              <th key={s.key} scope="col">
                {t(`series.${s.key}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {points.map((p) => (
            <tr key={p.bucket}>
              <th scope="row">{label(p.bucket)}</th>
              <td>{p.sent}</td>
              <td>{p.replied}</td>
              <td>{p.bounced}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}
