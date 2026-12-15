import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { StatsPanel } from "@/components/stats/stats-panel";
import { StatsRangeForm } from "@/components/stats/stats-range-form";
import { withoutQueryValues } from "@/lib/db";
import { requireMember } from "@/lib/session";
import { rangeFormProps, statsRange, statsReport } from "@/lib/stats";
import { loadCampaign } from "../data";

export async function generateMetadata({ params }: PageProps<"/campaigns/[id]/stats">): Promise<Metadata> {
  const { id } = await params;
  await requireMember();
  const data = await loadCampaign(id);
  return { title: `${data?.name ?? ""} · ${(await getTranslations("stats"))("title")}` };
}

export default async function CampaignStatsPage({ params, searchParams }: PageProps<"/campaigns/[id]/stats">) {
  await requireMember();
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const data = await loadCampaign(id);
  if (!data) notFound();
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const range = statsRange({ days: one(query.days), from: one(query.from), to: one(query.to) });
  const report = await withoutQueryValues(statsReport({ campaignId: id }, range));
  return (
    <div className="group/live grid gap-5">
      <div className="flex flex-wrap items-end justify-end gap-4">
        <StatsRangeForm {...rangeFormProps(range)} />
      </div>
      <StatsPanel report={report} range={range} scope={{ campaignId: id }} />
    </div>
  );
}
