import { getTranslations } from "next-intl/server";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { StatsPanel } from "@/components/stats/stats-panel";
import { StatsRangeForm } from "@/components/stats/stats-range-form";
import { campaignNames } from "@/lib/campaigns";
import { withoutQueryValues } from "@/lib/db";
import { requireMember } from "@/lib/session";
import { rangeFormProps, statsRange, statsReport } from "@/lib/stats";

export default async function HomePage({ searchParams }: PageProps<"/">) {
  const [{ user }, t, th, query] = await Promise.all([requireMember(), getTranslations("dashboard"), getTranslations("pageHeader"), searchParams]);
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const range = statsRange({ days: one(query.days), from: one(query.from), to: one(query.to) });
  const [report, campaigns] = await Promise.all([withoutQueryValues(statsReport({}, range)), campaignNames()]);
  const nothingYet = campaigns.length === 0;

  return (
    <div className="group/live grid gap-10">
      <PageHeader title={t("greeting", { name: user.name })} description={th("dashboard")} actions={!nothingYet && <StatsRangeForm {...rangeFormProps(range)} />} />
      {nothingYet ? (
        // Nothing sent yet: one teaching state, the three first steps in order (sparse-page rule).
        <EmptyState
          title={t("emptyTitle")}
          description={t("emptyBody")}
          options={(["mailbox", "contacts", "campaign"] as const).map((k) => ({
            key: k,
            title: t(`teach.${k}.title`),
            description: t(`teach.${k}.body`),
            href: { mailbox: "/mailboxes/new", contacts: "/contacts/import", campaign: "/campaigns" }[k],
          }))}
        />
      ) : (
        <StatsPanel report={report} range={range} scope={{}} />
      )}
    </div>
  );
}
