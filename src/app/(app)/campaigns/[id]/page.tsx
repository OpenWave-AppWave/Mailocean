import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { requireMember } from "@/lib/session";
import { campaignStats } from "@/lib/sending";
import { ReadinessList } from "./campaign-nav";
import { loadCampaign, loadReadiness } from "./data";

/** A launched campaign's overview: sending status, key numbers, readiness. A draft opens its first step. */
export default async function CampaignOverviewPage({ params }: PageProps<"/campaigns/[id]">) {
  await requireMember();
  const { id } = await params;
  const data = await loadCampaign(id);
  if (!data) notFound();
  if (data.status === "draft") redirect(`/campaigns/${id}/audience`);
  const [readiness, stats, t] = await Promise.all([loadReadiness(id), campaignStats(id), getTranslations("campaigns")]);

  return (
    <div className="grid gap-5">
      <section aria-labelledby="status" className="glass-dense grid gap-3 rounded-lg p-5">
        <div className="flex flex-wrap items-center gap-3">
          <h3 id="status" className="text-base font-semibold">
            {t("launch.title")}
          </h3>
          <span className={data.status === "active" ? "text-sm font-medium text-success" : "text-sm text-text-secondary"}>{t(`status.${data.status}`)}</span>
        </div>
        {data.status === "paused" && data.autoPause && (
          <p className="rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm">
            {t("launch.autoPaused", { sent: data.autoPause.sent, bounced: data.autoPause.bounced })}
          </p>
        )}
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {(
            [
              ["enrolled", stats.enrolled],
              ["active", stats.active],
              ["finished", stats.finished],
              ["sent", stats.sent],
              ["today", stats.today],
              ...Object.entries(stats.stopped).map(([reason, total]) => [`stopped.${reason}`, total] as const),
            ] as const
          ).map(([key, value]) => (
            <div key={key} className="rounded-md border border-border p-3">
              <dt className="text-xs text-text-secondary">{t(`launch.stats.${key}`)}</dt>
              <dd className="text-xl font-semibold tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
        <Link href={`/campaigns/${id}/stats`} className="justify-self-start text-sm font-medium underline-offset-2 hover:underline">
          {t("abResults.seeStats")}
        </Link>
      </section>

      <section aria-labelledby="readiness" className="glass-dense grid gap-3 rounded-lg p-5">
        <div className="flex flex-wrap items-center gap-3">
          <h3 id="readiness" className="text-base font-semibold">
            {t("readiness.title")}
          </h3>
          <span className={readiness?.ready ? "text-sm font-medium text-success" : "text-sm text-text-secondary"}>
            {readiness?.ready ? t("readiness.ready") : t("readiness.notReady")}
          </span>
        </div>
        <ReadinessList items={readiness?.items ?? []} />
      </section>
    </div>
  );
}
