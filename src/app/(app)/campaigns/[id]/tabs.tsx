import { getTranslations } from "next-intl/server";
import { SectionTabs } from "@/components/section-tabs";

export async function CampaignTabs({ id }: { id: string }) {
  const t = await getTranslations("stats.tabs");
  return (
    <SectionTabs
      label={t("campaign")}
      tabs={[
        { href: `/campaigns/${id}`, label: t("settings") },
        { href: `/campaigns/${id}/stats`, label: t("stats") },
      ]}
    />
  );
}
