import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { StatsPanel } from "@/components/stats/stats-panel";
import { StatsRangeForm } from "@/components/stats/stats-range-form";
import { withoutQueryValues } from "@/lib/db";
import { getMailbox } from "@/lib/mailboxes";
import { requireMember } from "@/lib/session";
import { rangeFormProps, statsRange, statsReport } from "@/lib/stats";
import { MailboxTabs } from "../tabs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function generateMetadata({ params }: PageProps<"/mailboxes/[id]/stats">): Promise<Metadata> {
  const { id } = await params;
  await requireMember();
  const box = UUID.test(id) ? await getMailbox(id) : null;
  return { title: `${box?.email ?? ""} · ${(await getTranslations("stats"))("title")}` };
}

export default async function MailboxStatsPage({ params, searchParams }: PageProps<"/mailboxes/[id]/stats">) {
  await requireMember();
  const [{ id }, query] = await Promise.all([params, searchParams]);
  if (!UUID.test(id)) notFound();
  const box = await getMailbox(id);
  if (!box) notFound();
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const range = statsRange({ days: one(query.days), from: one(query.from), to: one(query.to) });
  const report = await withoutQueryValues(statsReport({ mailboxId: id }, range));
  return (
    <div className="group/live grid gap-5">
      <div className="flex min-w-0 flex-wrap items-end justify-between gap-4">
        <div className="min-w-0 flex-1">
          <PageHeader title={<span className="[overflow-wrap:anywhere]">{box.email}</span>} />
        </div>
        <StatsRangeForm {...rangeFormProps(range)} />
      </div>
      <MailboxTabs id={id} />
      <StatsPanel report={report} range={range} scope={{ mailboxId: id }} />
    </div>
  );
}
