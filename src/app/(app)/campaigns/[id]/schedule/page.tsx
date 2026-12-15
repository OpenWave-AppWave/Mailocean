import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { requireMember } from "@/lib/session";
import { ScheduleForm } from "../campaign-forms";
import { loadCampaign } from "../data";

export default async function CampaignSchedulePage({ params }: PageProps<"/campaigns/[id]/schedule">) {
  await requireMember();
  const { id } = await params;
  const [data, t] = await Promise.all([loadCampaign(id), getTranslations("campaigns.schedule")]);
  if (!data) notFound();
  return (
    <section aria-labelledby="schedule" className="glass-dense grid gap-3 rounded-lg p-5">
      <h3 id="schedule" className="text-base font-semibold">
        {t("title")}
      </h3>
      <ScheduleForm
        campaignId={id}
        timeZones={Intl.supportedValuesOf("timeZone")}
        initial={{
          timeZone: data.timeZone,
          sendDays: data.sendDays,
          windowStart: data.windowStart,
          windowEnd: data.windowEnd,
          dailyNewLimit: data.dailyNewLimit,
          businessDays: data.businessDays,
          stopOnCompanyReply: data.stopOnCompanyReply,
        }}
      />
    </section>
  );
}
