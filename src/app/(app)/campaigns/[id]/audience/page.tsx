import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { audienceOptions } from "@/lib/campaigns";
import { requireMember } from "@/lib/session";
import { AudienceForm } from "../campaign-forms";
import { loadCampaign, loadReadiness } from "../data";

export default async function CampaignAudiencePage({ params }: PageProps<"/campaigns/[id]/audience">) {
  await requireMember();
  const { id } = await params;
  const [data, readiness, options, t] = await Promise.all([loadCampaign(id), loadReadiness(id), audienceOptions(), getTranslations("campaigns.audience")]);
  if (!data) notFound();
  return (
    <section aria-labelledby="audience" className="glass-dense grid gap-3 rounded-lg p-5">
      <h3 id="audience" className="text-base font-semibold">
        {t("title")}
      </h3>
      <AudienceForm campaignId={id} options={options} initial={{ listIds: data.listIds, mailboxIds: data.mailboxIds }} size={readiness?.audience ?? 0} />
    </section>
  );
}
