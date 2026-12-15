import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { StatsPanel } from "@/components/stats/stats-panel";
import { StatsRangeForm } from "@/components/stats/stats-range-form";
import { buttonVariants } from "@/components/ui/button";
import { WaveMark } from "@/components/wave-mark";
import { campaignNames } from "@/lib/campaigns";
import { withoutQueryValues } from "@/lib/db";
import { requireMember } from "@/lib/session";
import { rangeFormProps, statsRange, statsReport } from "@/lib/stats";

export default async function HomePage({ searchParams }: PageProps<"/">) {
  const [{ user }, t, query] = await Promise.all([requireMember(), getTranslations("dashboard"), searchParams]);
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const range = statsRange({ days: one(query.days), from: one(query.from), to: one(query.to) });
  const [report, campaigns] = await Promise.all([withoutQueryValues(statsReport({}, range)), campaignNames()]);
  const nothingYet = campaigns.length === 0;

  return (
    <div className="group/live grid gap-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <h1 className="text-xl font-semibold tracking-tight">{t("greeting", { name: user.name })}</h1>
        {!nothingYet && <StatsRangeForm {...rangeFormProps(range)} />}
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
        <StatsPanel report={report} range={range} scope={{}} />
      )}
    </div>
  );
}
