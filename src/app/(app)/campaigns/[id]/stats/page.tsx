import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { StatsPanel } from "@/components/stats/stats-panel";
import { StatsRangeForm } from "@/components/stats/stats-range-form";
import { getCampaign } from "@/lib/campaigns";
import { withoutQueryValues } from "@/lib/db";
import { requireMember } from "@/lib/session";
import { rangeFormProps, statsRange, statsReport } from "@/lib/stats";
import { CampaignTabs } from "../tabs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function generateMetadata({ params }: PageProps<"/campaigns/[id]/stats">): Promise<Metadata> {
  const { id } = await params;
  await requireMember();
  const data = UUID.test(id) ? await getCampaign(id) : null;
  return { title: `${data?.name ?? ""} · ${(await getTranslations("stats"))("title")}` };
}

export default async function CampaignStatsPage({ params, searchParams }: PageProps<"/campaigns/[id]/stats">) {
  await requireMember();
  const [{ id }, query] = await Promise.all([params, searchParams]);
  if (!UUID.test(id)) notFound();
  const data = await getCampaign(id);
  if (!data) notFound();
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const range = statsRange({ days: one(query.days), from: one(query.from), to: one(query.to) });
  const report = await withoutQueryValues(statsReport({ campaignId: id }, range));
  return (
    <div className="group/live grid gap-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <h2 className="truncate text-lg font-semibold">{data.name}</h2>
        <StatsRangeForm {...rangeFormProps(range)} />
      </div>
      <CampaignTabs id={id} />
      <StatsPanel report={report} range={range} scope={{ campaignId: id }} />
    </div>
  );
}
