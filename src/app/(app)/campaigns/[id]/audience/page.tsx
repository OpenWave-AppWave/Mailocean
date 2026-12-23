import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { audienceOptions, begunByMailbox, campaignSends } from "@/lib/campaigns";
import { requireMember } from "@/lib/session";
import { AudienceForm } from "../campaign-forms";
import { loadCampaign, loadReadiness } from "../data";

export default async function CampaignAudiencePage({ params }: PageProps<"/campaigns/[id]/audience">) {
  await requireMember();
  const { id } = await params;
  const [data, readiness, options, begun, sends, t] = await Promise.all([loadCampaign(id), loadReadiness(id), audienceOptions(), begunByMailbox(id), campaignSends(id), getTranslations("campaigns.audience")]);
  if (!data) notFound();
  return (
    <section aria-labelledby="audience" className="surface-panel grid gap-3 p-5">
      <h3 id="audience" className="text-base font-medium">
        {t("title")}
      </h3>
      <AudienceForm campaignId={id} options={options} begun={begun} sends={sends} initial={{ listIds: data.listIds, mailboxIds: data.mailboxIds }} size={readiness?.audience ?? 0} leftOut={readiness?.leftOut ?? 0} />
    </section>
  );
}
