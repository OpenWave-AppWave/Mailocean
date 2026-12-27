"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";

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
            className="inline-flex h-7 items-center gap-1.5 rounded-xs px-2 text-text-secondary shadow-[inset_0_0_0_1px_var(--border)] transition-colors duration-150 hover:bg-accent hover:text-foreground aria-pressed:font-medium aria-pressed:text-foreground aria-pressed:shadow-[inset_0_0_0_1px_var(--input)]"
          >
            <span aria-hidden className={`size-1.5 ${s.swatch} ${shown[s.key] ? "" : "opacity-30"}`} />
            {t(`series.${s.key}`)}
          </button>
        ))}
        <span className="ml-auto text-muted-foreground">{weekly ? t("byWeek") : t("byDay")}</span>
      </figcaption>
      <svg viewBox={`0 0 ${points.length * slot} ${height}`} preserveAspectRatio="none" className="h-44 w-full overflow-visible" aria-hidden>
        {[0.25, 0.5, 0.75].map((f) => (
          <line key={f} x1={0} x2={points.length * slot} y1={height * f} y2={height * f} className="stroke-border" strokeWidth={1} vectorEffect="non-scaling-stroke" />
        ))}
        <line x1={0} x2={points.length * slot} y1={height - 0.5} y2={height - 0.5} className="stroke-foreground" strokeWidth={1} vectorEffect="non-scaling-stroke" />
        {points.map((p, i) => (
          <g key={p.bucket} className="group/bar">
            <title>{`${label(p.bucket)}: ${active.map((s) => `${t(`series.${s.key}`)} ${p[s.key]}`).join(", ")}`}</title>
            <rect x={i * slot} y={0} width={slot} height={height} className="fill-transparent transition-colors duration-150 group-hover/bar:fill-accent" />
            <g>
              {active.map((s, j) => {
                const h = (p[s.key] / max) * (height - 4);
                return <rect key={s.key} x={i * slot + 1.5 + j * bar} y={height - h} width={Math.max(1, bar - 1)} height={h} fill={s.color} />;
              })}
            </g>
          </g>
        ))}
      </svg>
      <div aria-hidden className="flex justify-between text-xs text-muted-foreground tabular-nums">
        {ticks.map((i) => (
          <span key={i}>{label(points[i].bucket)}</span>
        ))}
      </div>
      {/* The class sits on a box: a table with `sr-only` stays as tall as its rows and stretches the page unseen. */}
      <div className="sr-only">
        <table>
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
      </div>
    </figure>
  );
}
