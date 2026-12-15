import { getTranslations } from "next-intl/server";
import { notFound, redirect } from "next/navigation";
import { audienceOptions } from "@/lib/campaigns";
import { requireMember } from "@/lib/session";
import { LaunchControls } from "../campaign-forms";
import { ReadinessList } from "../campaign-nav";
import { loadCampaign, loadReadiness } from "../data";
import { Preview } from "../preview";

/** The draft flow's last step: what is missing, a preview with test sends, and the launch. */
export default async function CampaignReviewPage({ params }: PageProps<"/campaigns/[id]/review">) {
  await requireMember();
  const { id } = await params;
  const data = await loadCampaign(id);
  if (!data) notFound();
  if (data.status !== "draft") redirect(`/campaigns/${id}`);
  const [readiness, options, t] = await Promise.all([loadReadiness(id), audienceOptions(), getTranslations("campaigns")]);
  const mailboxes = options.mailboxes.filter((m) => data.mailboxIds.includes(m.id)).map((m) => ({ id: m.id, email: m.email }));

  return (
    <div className="grid gap-5">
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

      <section aria-labelledby="preview" className="glass-dense grid gap-3 rounded-lg p-5">
        <h3 id="preview" className="text-base font-semibold">
          {t("preview.title")}
        </h3>
        <Preview campaignId={id} mailboxes={mailboxes} />
      </section>

      <section aria-labelledby="launch" className="glass-dense grid gap-3 rounded-lg p-5">
        <h3 id="launch" className="text-base font-semibold">
          {t("review.launchTitle")}
        </h3>
        <p className="text-sm text-text-secondary">{t("review.launchHelp")}</p>
        <LaunchControls campaignId={id} status={data.status} ready={readiness?.ready ?? false} />
      </section>
    </div>
  );
}
