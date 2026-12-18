import { cn } from "cn";
import { ArrowDownRight, ArrowUpRight, Download } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import type { ReactNode } from "react";
import { AnimatedNumber } from "@/components/animated-number";
import { CategoryBadge } from "@/components/category-badge";
import { SEGMENTS, type Range, type Scope, statsQuery, type StatsReport, type Totals } from "@/lib/stats";
import { PauseMailbox } from "./pause-mailbox";
import { StatsChart } from "./stats-chart";

const rate = (part: number, whole: number) => (whole > 0 ? part / whole : null);
const pct = (value: number | null) => (value === null ? "—" : `${(value * 100).toFixed(value > 0 && value < 0.1 ? 1 : 0)}%`);

/**
 * Small trend over the period (table rows, stat tiles): a line over an area that fades out towards the baseline.
 * The colour comes from `currentColor` (`text-chart-*`); a CSS mask makes the gradient, so no SVG ids are needed.
 */
function Sparkline({ values, className = "h-5 w-[72px] text-chart-2" }: { values: number[]; className?: string }) {
  if (values.length < 2 || values.every((v) => v === 0)) return <span className="text-xs text-muted-foreground">—</span>;
  const max = Math.max(...values);
  const w = 72;
  const h = 20;
  const points = values.map((v, i) => `${((i / (values.length - 1)) * w).toFixed(1)},${(h - 1 - (v / max) * (h - 2)).toFixed(1)}`).join(" ");
  return (
    <span aria-hidden className={cn("relative block", className)}>
      {/* Masks work reliably on the outer <svg> box, not on shapes inside it: the area gets its own layer. */}
      <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="absolute inset-0 size-full [mask-image:linear-gradient(to_bottom,black,transparent)]">
        <polygon points={`0,${h} ${points} ${w},${h}`} fill="currentColor" fillOpacity={0.3} />
      </svg>
      <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="absolute inset-0 size-full overflow-visible">
        <polyline points={points} fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      </svg>
    </span>
  );
}

function Section({ id, title, action, children, className }: { id: string; title: string; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section aria-labelledby={id} className={cn("glass-dense grid content-start gap-3 rounded-lg p-5", className)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={id} className="text-base font-semibold">
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

const th = "px-3 py-2 text-right font-medium first:pl-0 first:text-left";
const td = "px-3 py-2 text-right tabular-nums";

/**
 * One statistics panel (feature 024): the dashboard, a campaign's or a mailbox's statistics tab show the same
 * blocks for their scope.
 */
export async function StatsPanel({ report, range, scope }: { report: StatsReport; range: Range; scope: Scope }) {
  const query = statsQuery(range, scope);
  const [t, format] = await Promise.all([getTranslations("stats"), getFormatter()]);
  const { totals: now, previous: before } = report;
  const csv = (table: string) => (
    <a href={`/api/stats/${table}?${query}`} download className="inline-flex items-center gap-1.5 text-xs font-medium text-text-secondary underline-offset-2 hover:text-foreground hover:underline">
      <Download aria-hidden className="size-3.5" />
      {t("csv.download")}
    </a>
  );
  const bounced = (x: Totals) => x.bouncedHard + x.bouncedSoft;
  // Higher is better for everything but bounces, failures and opt-outs.
  const tiles: { key: string; value: number; was: number; note: string; lowerIsBetter?: boolean; warn?: boolean }[] = [
    { key: "sent", value: now.sent, was: before.sent, note: t("contactedNote", { count: now.contacted }) },
    { key: "replied", value: now.replied, was: before.replied, note: t("ofContacted", { rate: pct(rate(now.replied, now.contacted)) }) },
    { key: "positive", value: now.positive, was: before.positive, note: t("ofReplies", { rate: pct(rate(now.positive, now.replied)) }) },
    {
      key: "bounced",
      value: bounced(now),
      was: bounced(before),
      note: t("bounceNote", { rate: pct(rate(bounced(now), now.sent)), hard: now.bouncedHard, soft: now.bouncedSoft }),
      lowerIsBetter: true,
      warn: (rate(bounced(now), now.sent) ?? 0) > 0.03,
    },
    { key: "unsubscribed", value: now.unsubscribed, was: before.unsubscribed, note: t("unsubscribedNote"), lowerIsBetter: true },
  ];
  const delta = (value: number, was: number, lowerIsBetter?: boolean) => {
    if (was === 0) return value === 0 ? null : <span className="text-xs text-text-secondary">{t("new")}</span>;
    const change = (value - was) / was;
    if (Math.abs(change) < 0.005) return <span className="text-xs text-text-secondary">±0%</span>;
    const good = lowerIsBetter ? change < 0 : change > 0;
    const Arrow = change > 0 ? ArrowUpRight : ArrowDownRight;
    return (
      <span className={cn("inline-flex items-center gap-0.5 text-xs font-medium", good ? "text-success" : "text-destructive")}>
        <Arrow aria-hidden className="size-3.5" />
        <span className="sr-only">{change > 0 ? t("up") : t("down")} </span>
        {Math.round(Math.abs(change) * 100)}%
      </span>
    );
  };
  const funnel = [
    ["enrolled", report.funnel.enrolled],
    ["contacted", report.funnel.contacted],
    ["replied", report.funnel.replied],
    ["positive", report.funnel.positive],
    ["meetings", report.funnel.meetings],
    ["won", report.funnel.won],
  ] as const;
  const funnelMax = Math.max(1, ...funnel.map(([, v]) => v));
  const heat = new Map(report.heatmap.map((h) => [`${h.dow}-${h.hour}`, h.total]));
  const heatMax = Math.max(1, ...report.heatmap.map((h) => h.total));
  const days = [1, 2, 3, 4, 5, 6, 7];

  return (
    <div className="grid gap-6 transition-opacity duration-120 group-has-[[data-pending]]/live:opacity-60">
      {report.alerts.length > 0 && (
        <section aria-labelledby="stats-alerts" className="grid gap-2 rounded-lg border border-warning/40 bg-warning/10 p-4">
          <h2 id="stats-alerts" className="text-sm font-semibold text-warning">
            {t("alerts.title")}
          </h2>
          <ul className="grid gap-2">
            {report.alerts.map((a, i) => (
              <li key={i} className="flex animate-enter flex-wrap items-center justify-between gap-2 text-sm">
                <span>
                  {a.kind === "bounce_rate" && t("alerts.bounceRate", { rate: pct(a.rate), sent: a.sent })}
                  {a.kind === "reply_drop" && t("alerts.replyDrop", { now: pct(a.now), before: pct(a.before) })}
                  {a.kind === "mailbox_bounce" && t("alerts.mailboxBounce", { email: a.email, rate: pct(a.rate) })}
                  {a.kind === "mailbox_spam" && (a.email ? t("alerts.mailboxSpam", { email: a.email, rate: pct(a.rate) }) : t("alerts.thisMailboxSpam", { rate: pct(a.rate) }))}
                  {a.kind === "dmarc_fail" && t("alerts.dmarcFail", { domain: a.domain, failed: a.failed, messages: a.messages })}
                </span>
                {a.kind === "dmarc_fail" && (
                  <Link href={`/domains/${a.id}`} className="text-sm font-medium underline underline-offset-2">
                    {t("alerts.openDomain")}
                  </Link>
                )}
                {(a.kind === "mailbox_bounce" || a.kind === "mailbox_spam") && a.email && !a.paused && <PauseMailbox id={a.id} email={a.email} />}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-labelledby="stats-totals" className="grid gap-3">
        <h2 id="stats-totals" className="sr-only">
          {t("totals")}
        </h2>
        {/* Outcomes first and large, with their trend; the warning counts sit beside them, smaller. */}
        <div className="grid grid-cols-2 gap-3 sm:gap-4 @4xl/main:grid-cols-[repeat(3,minmax(0,1fr))_minmax(0,0.8fr)]">
          {tiles.slice(0, 3).map((tile, i) => (
            <dl key={tile.key} className="glass-panel grid min-w-0 animate-enter grid-cols-[minmax(0,1fr)_auto] grid-rows-[auto_auto_minmax(2.5rem,1fr)_auto] items-center gap-2 rounded-lg p-4 sm:p-5" style={{ animationDelay: `${i * 40}ms` }}>
              <dt className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                <span aria-hidden className={cn("size-2 rounded-full", tile.key === "sent" ? "bg-chart-2" : "bg-chart-1")} />
                {t(`tiles.${tile.key}`)}
              </dt>
              <dd>{delta(tile.value, tile.was, tile.lowerIsBetter)}</dd>
              <dd className="col-span-2 text-3xl leading-none font-semibold tracking-tight">
                <AnimatedNumber value={tile.value} />
              </dd>
              <dd className="col-span-2 flex items-end self-stretch">
                {tile.key === "positive" ? (
                  // Share of replies that were positive, as a bar under the number.
                  <div className="w-full pb-1">
                    <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                      <div className="h-full origin-left animate-tide-in rounded-full bg-linear-to-r from-chart-1/50 to-chart-1" style={{ width: `${(rate(now.positive, now.replied) ?? 0) * 100}%` }} />
                    </div>
                  </div>
                ) : (
                  <Sparkline values={report.series.map((p) => (tile.key === "sent" ? p.sent : p.replied))} className={cn("h-full max-h-16 min-h-10 w-full", tile.key === "sent" ? "text-chart-2" : "text-chart-1")} />
                )}
              </dd>
              <dd className="col-span-2 text-xs text-text-secondary">{tile.note}</dd>
            </dl>
          ))}
          <div className="grid min-w-0 gap-3 sm:gap-4">
            {tiles.slice(3).map((tile, i) => (
              <dl key={tile.key} className="glass-panel grid min-w-0 animate-enter content-center gap-1 rounded-lg px-4 py-4 sm:px-5" style={{ animationDelay: `${(i + 3) * 40}ms` }}>
                <dt className="text-xs font-medium text-muted-foreground">{t(`tiles.${tile.key}`)}</dt>
                <dd className="flex items-baseline gap-2">
                  <AnimatedNumber value={tile.value} className={cn("text-xl font-semibold tracking-tight", tile.warn && "text-destructive")} />
                  {delta(tile.value, tile.was, tile.lowerIsBetter)}
                </dd>
                <dd className={tile.warn ? "text-xs font-medium text-destructive" : "text-xs text-text-secondary"}>{tile.note}</dd>
              </dl>
            ))}
          </div>
        </div>
        <p className="text-xs text-text-secondary">{t("comparedWith", { days: range.days })}</p>
      </section>

      <div className="grid gap-6 @4xl/main:grid-cols-[2fr_1fr]">
        <Section id="stats-over-time" title={t("overTime")} action={csv("series")}>
          <StatsChart points={report.series} weekly={range.weekly} />
        </Section>
        <Section id="stats-funnel" title={t("funnel.title")}>
          <ol className="grid gap-2">
            {funnel.map(([key, value], i) => (
              <li key={key} className="grid gap-1">
                <div className="flex items-baseline justify-between gap-2 text-sm">
                  <span>{t(`funnel.${key}`)}</span>
                  <span className="tabular-nums">
                    {format.number(value)}
                    {i > 0 && funnel[i - 1][1] > 0 && <span className="ml-1.5 text-xs text-text-secondary">{pct(value / funnel[i - 1][1])}</span>}
                  </span>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-muted">
                  <div className="h-full origin-left animate-tide-in rounded-full bg-linear-to-r from-chart-1/45 to-chart-1" style={{ width: `${(value / funnelMax) * 100}%`, animationDelay: `${i * 60}ms` }} />
                </div>
              </li>
            ))}
          </ol>
          {report.funnel.wonValue > 0 && <p className="text-sm text-text-secondary">{t("funnel.value", { value: format.number(report.funnel.wonValue, { style: "currency", currency: "PLN", maximumFractionDigits: 0 }) })}</p>}
        </Section>
      </div>

      {/* The heatmap needs about 25rem with its padding, more than a third of the widest page: it takes its own row. */}
      <div className="grid gap-6 @2xl/main:grid-cols-2">
        <Section id="stats-categories" title={t("categories")}>
          {report.categories.length === 0 ? (
            <p className="text-sm text-text-secondary">{t("noReplies")}</p>
          ) : (
            <ul className="grid gap-2">
              {report.categories.map((c) => (
                <li key={c.category ?? "none"} className="flex items-center justify-between gap-3 text-sm">
                  <CategoryBadge category={c.category} />
                  <span className="tabular-nums">{c.total}</span>
                </li>
              ))}
            </ul>
          )}
        </Section>
        <Section id="stats-deliverability" title={t("deliverability.title")}>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
            {(
              [
                ["hard", now.bouncedHard],
                ["soft", now.bouncedSoft],
                ["failed", now.failed],
                ["unsubscribed", now.unsubscribed],
              ] as const
            ).map(([key, value]) => (
              <div key={key} className="grid">
                <dt className="text-xs text-text-secondary">{t(`deliverability.${key}`)}</dt>
                <dd className="font-semibold tabular-nums">
                  {value} <span className="text-xs font-normal text-text-secondary">{pct(rate(value, now.sent))}</span>
                </dd>
              </div>
            ))}
          </dl>
          {report.mailboxWarmup && (
            <p className="text-sm">
              {t("deliverability.warmup", {
                inbox: pct(rate(report.mailboxWarmup.inbox, report.mailboxWarmup.inbox + report.mailboxWarmup.spam + report.mailboxWarmup.missing)),
                spam: report.mailboxWarmup.spam,
                missing: report.mailboxWarmup.missing,
              })}
            </p>
          )}
          {report.risky.sent > 0 && (
            <p className="text-sm">{t("deliverability.risky", { sent: report.risky.sent, bounced: report.risky.bounced, rate: pct(rate(report.risky.bounced, report.risky.sent)) })}</p>
          )}
          <p className="text-xs text-text-secondary">{t("deliverability.note")}</p>
        </Section>
        <Section id="stats-timing" title={t("timing.title")} className="@2xl/main:col-span-2">
          <p className="text-sm">
            {report.medianHours === null
              ? t("timing.noMedian")
              : t("timing.median", { time: report.medianHours < 48 ? t("timing.hours", { count: Math.round(report.medianHours) }) : t("timing.days", { count: Math.round(report.medianHours / 24) }) })}
          </p>
          {/* relative: the cells' absolutely placed sr-only labels stay inside the scroll box. */}
          <div className="relative overflow-x-auto rounded-md contain-inline-size focus-visible:outline-2" tabIndex={0}>
            <table className="text-[10px] text-text-secondary">
              <caption className="sr-only">{t("timing.heatmap")}</caption>
              <thead>
                <tr>
                  <th scope="col" className="sr-only">
                    {t("timing.day")}
                  </th>
                  {Array.from({ length: 24 }, (_, h) => (
                    <th key={h} scope="col" className="w-3 font-normal">
                      {h % 6 === 0 ? h : <span className="sr-only">{h}</span>}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {days.map((d) => (
                  <tr key={d}>
                    <th scope="row" className="pr-1 text-left font-normal">
                      {t(`timing.dow.${d}`)}
                    </th>
                    {Array.from({ length: 24 }, (_, h) => {
                      const v = heat.get(`${d}-${h}`) ?? 0;
                      return (
                        <td key={h} className="p-[1px]">
                          <span
                            title={`${t(`timing.dow.${d}`)} ${h}:00 · ${v}`}
                            className="block size-3 rounded-[3px] bg-chart-1"
                            style={{ opacity: v === 0 ? 0.08 : 0.25 + (v / heatMax) * 0.75 }}
                          >
                            <span className="sr-only">{v}</span>
                          </span>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>
      </div>

      {scope.campaignId && (
        <Section id="stats-variants" title={t("variants.title")} action={csv("variants")}>
          {report.variants.every((v) => v.sent === 0) ? (
            <p className="text-sm text-text-secondary">{t("noActivity")}</p>
          ) : (
            <div className="overflow-x-auto rounded-md contain-inline-size focus-visible:outline-2" tabIndex={0}>
              <table className="w-full min-w-[32rem] text-sm">
                <thead className="text-left text-xs text-text-secondary">
                  <tr>
                    {["stepVariant", "sent", "replied", "replyRate", "positive"].map((k) => (
                      <th key={k} scope="col" className={th}>
                        {t(`variants.${k}`)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {report.variants.map((v) => (
                    <tr key={v.id}>
                      <th scope="row" className="py-2 pr-3 text-left font-medium">
                        {t("variants.label", { step: v.step + 1, letter: String.fromCharCode(65 + v.position) })}
                        {v.winner && (
                          <span className="ml-2 rounded-full bg-success/15 px-2 py-0.5 text-xs font-medium text-success" title={t("variants.winnerHelp", { p: (v.pValue ?? 0).toFixed(3) })}>
                            {t("variants.winner")}
                          </span>
                        )}
                      </th>
                      <td className={td}>{v.sent}</td>
                      <td className={td}>{v.replied}</td>
                      <td className={td}>{pct(rate(v.replied, v.sent))}</td>
                      <td className={td}>{v.positive}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="text-xs text-text-secondary">{t("variants.note")}</p>
        </Section>
      )}

      {!scope.campaignId && (
        <Section id="stats-campaigns" title={t("campaigns")} action={report.campaigns.length > 0 && csv("campaigns")}>
          {report.campaigns.length === 0 ? (
            <p className="text-sm text-text-secondary">{t("noActivity")}</p>
          ) : (
            <div className="overflow-x-auto rounded-md contain-inline-size focus-visible:outline-2" tabIndex={0}>
              <table className="w-full min-w-[40rem] text-sm">
                <thead className="text-xs text-text-secondary">
                  <tr>
                    {["campaign", "trend", "sent", "contacted", "replied", "replyRate", "positive", "bounced"].map((k) => (
                      <th key={k} scope="col" className={th}>
                        {t(`columns.${k}`)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {report.campaigns.map((c) => (
                    <tr key={c.id} className="transition-colors hover:bg-accent/40">
                      <th scope="row" className="py-2 pr-3 text-left font-medium">
                        <Link href={`/campaigns/${c.id}/stats`} className="block max-w-53 truncate hover:underline">
                          {c.name}
                        </Link>
                      </th>
                      <td className="px-3 py-2">
                        <Sparkline values={c.spark} />
                      </td>
                      <td className={td}>{c.sent}</td>
                      <td className={td}>{c.contacted}</td>
                      <td className={td}>{c.replied}</td>
                      <td className={td}>{pct(rate(c.replied, c.contacted))}</td>
                      <td className={td}>{c.positive}</td>
                      <td className={cn(td, (rate(c.bounced, c.sent) ?? 0) > 0.03 && "font-medium text-destructive")}>{c.bounced}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Section>
      )}

      {!scope.mailboxId && (
        <Section id="stats-mailboxes" title={t("mailboxes")} action={report.mailboxes.length > 0 && csv("mailboxes")}>
          {report.mailboxes.length === 0 ? (
            <p className="text-sm text-text-secondary">{t("noActivity")}</p>
          ) : (
            <div className="overflow-x-auto rounded-md contain-inline-size focus-visible:outline-2" tabIndex={0}>
              <table className="w-full min-w-[40rem] text-sm">
                <thead className="text-xs text-text-secondary">
                  <tr>
                    {["mailbox", "trend", "sent", "replied", "bounced", "bounceRate", "warmupInbox"].map((k) => (
                      <th key={k} scope="col" className={th}>
                        {t(`columns.${k}`)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {report.mailboxes.map((m) => {
                    const bounceRate = rate(m.bounced, m.sent);
                    const placed = m.warmup ? m.warmup.inbox + m.warmup.spam + m.warmup.missing : 0;
                    return (
                      <tr key={m.id} className="transition-colors hover:bg-accent/40">
                        <th scope="row" className="py-2 pr-3 text-left font-medium">
                          <Link href={`/mailboxes/${m.id}/stats`} className="block max-w-61 truncate hover:underline">
                            {m.email}
                          </Link>
                        </th>
                        <td className="px-3 py-2">
                          <Sparkline values={m.spark} />
                        </td>
                        <td className={td}>{m.sent}</td>
                        <td className={td}>{m.replied}</td>
                        <td className={td}>{m.bounced}</td>
                        <td className={cn(td, (bounceRate ?? 0) > 0.03 && "font-medium text-destructive")}>{pct(bounceRate)}</td>
                        <td className={td}>{placed ? pct(m.warmup!.inbox / placed) : "—"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Section>
      )}

      <Section id="stats-members" title={t("members.title")} action={report.members.length > 0 && csv("members")}>
        {report.members.length === 0 ? (
          <p className="text-sm text-text-secondary">{t("noActivity")}</p>
        ) : (
          <div className="overflow-x-auto rounded-md contain-inline-size focus-visible:outline-2" tabIndex={0}>
            <table className="w-full min-w-[40rem] text-sm">
              <thead className="text-xs text-text-secondary">
                <tr>
                  {["member", "sent", "contacted", "replied", "positive", "answers", "won"].map((k) => (
                    <th key={k} scope="col" className={th}>
                      {t(`members.${k}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {report.members.map((m) => (
                  <tr key={m.id}>
                    <th scope="row" className="py-2 pr-3 text-left font-medium">
                      <div className="max-w-53 truncate">{m.name}</div>
                    </th>
                    <td className={td}>{m.sent}</td>
                    <td className={td}>{m.contacted}</td>
                    <td className={td}>{m.replied}</td>
                    <td className={td}>{m.positive}</td>
                    <td className={td}>{m.answers}</td>
                    <td className={td}>
                      {m.won}
                      {m.wonValue > 0 && <span className="ml-1 text-xs text-text-secondary">{format.number(m.wonValue, { style: "currency", currency: "PLN", maximumFractionDigits: 0 })}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="text-xs text-text-secondary">{t("members.note")}</p>
      </Section>

      <Section id="stats-segments" title={t("segments.heading")} action={csv("segments")}>
        <div className="grid gap-6 @2xl/main:grid-cols-2">
          {SEGMENTS.map((segment) => (
            <div key={segment} className="grid min-w-0 content-start gap-2">
              <h3 className="text-sm font-medium">{t(`segments.${segment}`)}</h3>
              {report.segments[segment].length === 0 ? (
                <p className="text-sm text-text-secondary">{t("noActivity")}</p>
              ) : (
                <div className="overflow-x-auto rounded-md contain-inline-size focus-visible:outline-2" tabIndex={0}>
                  <table className="w-full text-sm">
                    <thead className="text-xs text-text-secondary">
                      <tr>
                        <th scope="col" className={th}>
                          {t("segments.value")}
                        </th>
                        <th scope="col" className={th}>
                          {t("columns.contacted")}
                        </th>
                        <th scope="col" className={th}>
                          {t("columns.replyRate")}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {report.segments[segment].map((g) => (
                        <tr key={g.value ?? "other"}>
                          <th scope="row" className="py-1.5 pr-3 text-left font-normal">
                            <div className="max-w-45 truncate">
                              {g.value === null ? <span className="text-text-secondary">{t("segments.other")}</span> : segment === "source" ? t(`segments.sources.${g.value === "Google Maps" ? "maps" : g.value === "Apollo" ? "apollo" : g.value}`) : g.value}
                            </div>
                          </th>
                          <td className={td}>{g.contacted}</td>
                          <td className={td}>
                            <span className="inline-flex items-center justify-end gap-2">
                              <span aria-hidden className="h-1.5 w-12 overflow-hidden rounded-full bg-muted">
                                <span className="block h-full rounded-full bg-chart-1" style={{ width: `${(rate(g.replied, g.contacted) ?? 0) * 100}%` }} />
                              </span>
                              {pct(rate(g.replied, g.contacted))}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ))}
        </div>
      </Section>
    </div>
  );
}
