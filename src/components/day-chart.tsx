import { getFormatter, getTranslations } from "next-intl/server";

type Day = { day: string; sent: number; replied: number };

/** Sent and replies per day as paired bars; the same numbers are in a table for screen readers. */
export async function DayChart({ series }: { series: Day[] }) {
  const [t, format] = await Promise.all([getTranslations("dashboard"), getFormatter()]);
  const max = Math.max(1, ...series.map((d) => Math.max(d.sent, d.replied)));
  const slot = 12;
  const height = 120;
  const label = (day: string) => format.dateTime(new Date(`${day}T12:00:00Z`), { day: "numeric", month: "short" });
  const ticks = [0, Math.floor((series.length - 1) / 2), series.length - 1];
  return (
    <figure className="grid gap-3">
      <figcaption className="flex flex-wrap items-center gap-4 text-xs text-text-secondary">
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="size-2.5 rounded-sm bg-chart-2" />
          {t("sent")}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="size-2.5 rounded-full bg-chart-1" />
          {t("replied")}
        </span>
      </figcaption>
      <svg viewBox={`0 0 ${series.length * slot} ${height}`} preserveAspectRatio="none" className="h-36 w-full overflow-visible" aria-hidden>
        <line x1={0} x2={series.length * slot} y1={height - 0.5} y2={height - 0.5} className="stroke-border" strokeWidth={1} vectorEffect="non-scaling-stroke" />
        {series.map((d, i) => {
          const sentH = (d.sent / max) * (height - 4);
          const repliedH = (d.replied / max) * (height - 4);
          return (
            <g key={d.day} className="transition-opacity duration-[120ms] hover:opacity-80">
              <title>{`${label(d.day)}: ${t("sent")} ${d.sent}, ${t("replied")} ${d.replied}`}</title>
              <rect x={i * slot} y={0} width={slot} height={height} className="fill-transparent" />
              {/* Bars rise from the baseline one day after another (capped, so 90 days still arrive quickly). */}
              <g className="origin-bottom animate-tide-rise [transform-box:fill-box]" style={{ animationDelay: `${Math.min(i * 12, 360)}ms` }}>
                <rect x={i * slot + 1.5} y={height - sentH} width={5} height={sentH} rx={1.5} className="fill-chart-2" />
                <rect x={i * slot + 6.5} y={height - repliedH} width={4} height={repliedH} rx={1.5} className="fill-chart-1" />
              </g>
            </g>
          );
        })}
      </svg>
      <div aria-hidden className="flex justify-between text-xs text-text-secondary tabular-nums">
        {ticks.map((i) => (
          <span key={i}>{label(series[i].day)}</span>
        ))}
      </div>
      <table className="sr-only">
        <caption>{t("chartTitle")}</caption>
        <thead>
          <tr>
            <th scope="col">{t("day")}</th>
            <th scope="col">{t("sent")}</th>
            <th scope="col">{t("replied")}</th>
          </tr>
        </thead>
        <tbody>
          {series.map((d) => (
            <tr key={d.day}>
              <th scope="row">{label(d.day)}</th>
              <td>{d.sent}</td>
              <td>{d.replied}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}
