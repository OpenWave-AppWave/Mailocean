import { getTranslations } from "next-intl/server";
import { notFound, redirect } from "next/navigation";
import { audienceOptions } from "@/lib/campaigns";
import { Badge } from "@/components/ui/badge";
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
      <section aria-labelledby="readiness" className="surface-panel grid gap-3 p-5">
        <div className="flex flex-wrap items-center gap-3">
          <h3 id="readiness" className="text-base font-medium">
            {t("readiness.title")}
          </h3>
          <Badge variant={readiness?.ready ? "success" : "neutral"}>{readiness?.ready ? t("readiness.ready") : t("readiness.notReady")}</Badge>
        </div>
        <ReadinessList items={readiness?.items ?? []} />
      </section>

      <section aria-labelledby="preview" className="surface-panel grid gap-3 p-5">
        <h3 id="preview" className="text-base font-medium">
          {t("preview.title")}
        </h3>
        <Preview campaignId={id} mailboxes={mailboxes} />
      </section>

      <section aria-labelledby="launch" className="surface-panel grid gap-3 p-5">
        <h3 id="launch" className="text-base font-medium">
          {t("review.launchTitle")}
        </h3>
        <p className="text-sm text-text-secondary">{t("review.launchHelp")}</p>
        <LaunchControls campaignId={id} name={data.name} status={data.status} ready={readiness?.ready ?? false} />
      </section>
    </div>
  );
}
