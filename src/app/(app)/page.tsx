import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { CategoryBadge } from "@/components/category-badge";
import { DayChart } from "@/components/day-chart";
import { NativeSelect } from "@/components/native-select";
import { LiveFilterForm } from "@/components/live-filter-form";
import { buttonVariants } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { WaveMark } from "@/components/wave-mark";
import { listCampaigns } from "@/lib/campaigns";
import { requireMember } from "@/lib/session";
import { dashboard, type Period, PERIODS } from "@/lib/stats";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// A bounce rate above this hurts a mailbox's reputation.
const BOUNCE_WARNING = 0.05;

const rate = (part: number, whole: number) => (whole > 0 ? part / whole : null);

export default async function HomePage({ searchParams }: PageProps<"/">) {
  const [{ user }, t, query] = await Promise.all([requireMember(), getTranslations("dashboard"), searchParams]);
  const days = (PERIODS as readonly number[]).includes(Number(query.days)) ? (Number(query.days) as Period) : 30;
  const campaignId = typeof query.campaign === "string" && UUID.test(query.campaign) ? query.campaign : null;
  const [data, campaigns] = await Promise.all([dashboard(days, campaignId), listCampaigns()]);
  const percent = (value: number | null) => (value === null ? "—" : `${(value * 100).toFixed(value < 0.1 && value > 0 ? 1 : 0)}%`);
  const { totals } = data;
  const tiles = [
    { key: "sent", value: totals.sent, note: t("contactedNote", { count: totals.contacted }) },
    { key: "replied", value: totals.replied, note: t("replyNote", { rate: percent(rate(totals.replied, totals.contacted)) }) },
    { key: "positive", value: totals.positive, note: t("positiveNote", { rate: percent(rate(totals.positive, totals.replied)) }) },
    { key: "bounced", value: totals.bounced, note: t("rateNote", { rate: percent(rate(totals.bounced, totals.sent)) }), warn: (rate(totals.bounced, totals.sent) ?? 0) > BOUNCE_WARNING },
    ...(data.unsubscribed === null ? [] : [{ key: "unsubscribed", value: data.unsubscribed, note: t("unsubscribedNote") }]),
  ];
  const nothingYet = campaigns.length === 0;

  return (
    <div className="group/live grid gap-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <h1 className="text-xl font-semibold tracking-tight">{t("greeting", { name: user.name })}</h1>
        {!nothingYet && (
          <LiveFilterForm role={undefined} className="flex flex-wrap items-end gap-3" aria-label={t("filters")}>
            <div className="grid gap-1.5">
              <Label htmlFor="dashboard-days">{t("period")}</Label>
              <NativeSelect id="dashboard-days" name="days" defaultValue={String(days)}>
                {PERIODS.map((p) => (
                  <option key={p} value={p}>
                    {t("lastDays", { count: p })}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="dashboard-campaign">{t("campaign")}</Label>
              <NativeSelect id="dashboard-campaign" name="campaign" defaultValue={campaignId ?? ""} className="max-w-60">
                <option value="">{t("allCampaigns")}</option>
                {campaigns.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </NativeSelect>
            </div>
          </LiveFilterForm>
        )}
      </div>

      {nothingYet ? (
        <section className="glass-panel mx-auto mt-8 grid max-w-md justify-items-center gap-3 rounded-xl p-8 text-center">
          <WaveMark className="h-5 w-12" />
          <h2 className="text-base font-semibold">{t("emptyTitle")}</h2>
          <p className="text-sm text-text-secondary">{t("emptyBody")}</p>
          <Link href="/campaigns" className={buttonVariants()}>
            {t("emptyAction")}
          </Link>
        </section>
      ) : (
        <div className="grid gap-6 transition-opacity duration-120 group-has-[[data-pending]]/live:opacity-60">
          <section aria-labelledby="totals" className="grid gap-3">
            <h2 id="totals" className="sr-only">
              {t("totals")}
            </h2>
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-[repeat(auto-fit,minmax(11rem,1fr))] sm:gap-4">
              {tiles.map((tile, i) => (
                <div key={tile.key} className="glass-panel grid animate-enter gap-1 rounded-lg p-5" style={{ animationDelay: `${i * 40}ms` }}>
                  <dt className="text-xs font-medium text-muted-foreground">{t(tile.key)}</dt>
                  <dd className="text-3xl font-semibold tracking-tight tabular-nums">{tile.value}</dd>
                  <dd className={tile.warn ? "text-xs font-medium text-destructive" : "text-xs text-text-secondary"}>{tile.note}</dd>
                </div>
              ))}
            </dl>
          </section>

          <div className="grid gap-6 lg:grid-cols-[2fr_1fr]">
            <section aria-labelledby="per-day" className="glass-dense grid gap-3 rounded-lg p-5">
              <h2 id="per-day" className="text-base font-semibold">
                {t("chartTitle")}
              </h2>
              <DayChart series={data.series} />
            </section>
            <section aria-labelledby="categories" className="glass-dense grid content-start gap-3 rounded-lg p-5">
              <h2 id="categories" className="text-base font-semibold">
                {t("categories")}
              </h2>
              {data.categories.length === 0 ? (
                <p className="text-sm text-text-secondary">{t("noReplies")}</p>
              ) : (
                <ul className="grid gap-2">
                  {data.categories.map((c) => (
                    <li key={c.category ?? "none"} className="flex items-center justify-between gap-3 text-sm">
                      <CategoryBadge category={c.category} />
                      <span className="tabular-nums">{c.total}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>

          <section aria-labelledby="by-campaign" className="glass-dense grid gap-3 rounded-lg p-5">
            <h2 id="by-campaign" className="text-base font-semibold">
              {t("byCampaign")}
            </h2>
            {data.campaigns.length === 0 ? (
              <p className="text-sm text-text-secondary">{t("noActivity")}</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[36rem] text-sm">
                  <thead className="text-left text-xs text-text-secondary">
                    <tr>
                      <th scope="col" className="py-2 pr-3 font-medium">
                        {t("campaign")}
                      </th>
                      {["sent", "contacted", "replied", "replyRate", "positive", "bounced"].map((k) => (
                        <th key={k} scope="col" className="px-3 py-2 text-right font-medium">
                          {t(k)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {data.campaigns.map((c) => (
                      <tr key={c.id} className="transition-colors hover:bg-accent/40">
                        <th scope="row" className="max-w-64 truncate py-2 pr-3 text-left font-medium">
                          <Link href={`/campaigns/${c.id}`} className="hover:underline">
                            {c.name}
                          </Link>
                        </th>
                        <td className="px-3 py-2 text-right tabular-nums">{c.sent}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{c.contacted}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{c.replied}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{percent(rate(c.replied, c.contacted))}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{c.positive}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{c.bounced}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {!campaignId && (
            <section aria-labelledby="by-mailbox" className="glass-dense grid gap-3 rounded-lg p-5">
              <h2 id="by-mailbox" className="text-base font-semibold">
                {t("byMailbox")}
              </h2>
              {data.mailboxes.length === 0 ? (
                <p className="text-sm text-text-secondary">{t("noActivity")}</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[30rem] text-sm">
                    <thead className="text-left text-xs text-text-secondary">
                      <tr>
                        <th scope="col" className="py-2 pr-3 font-medium">
                          {t("mailbox")}
                        </th>
                        {["sent", "replied", "bounced", "bounceRate"].map((k) => (
                          <th key={k} scope="col" className="px-3 py-2 text-right font-medium">
                            {t(k)}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {data.mailboxes.map((m) => {
                        const bounceRate = rate(m.bounced, m.sent);
                        return (
                          <tr key={m.id} className="transition-colors hover:bg-accent/40">
                            <th scope="row" className="max-w-64 truncate py-2 pr-3 text-left font-medium">
                              <Link href={`/mailboxes/${m.id}`} className="hover:underline">
                                {m.email}
                              </Link>
                            </th>
                            <td className="px-3 py-2 text-right tabular-nums">{m.sent}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{m.replied}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{m.bounced}</td>
                            <td className={(bounceRate ?? 0) > BOUNCE_WARNING ? "px-3 py-2 text-right font-medium text-destructive tabular-nums" : "px-3 py-2 text-right tabular-nums"}>
                              {percent(bounceRate)}
                              {(bounceRate ?? 0) > BOUNCE_WARNING && <span className="sr-only"> {t("highBounce")}</span>}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}
        </div>
      )}
    </div>
  );
}
