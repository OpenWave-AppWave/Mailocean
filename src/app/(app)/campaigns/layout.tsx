import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { SectionTabs } from "@/components/section-tabs";

export default async function CampaignsLayout({ children }: { children: ReactNode }) {
  const t = await getTranslations("campaigns");
  return (
    <div className="grid gap-6">
      <div className="grid gap-3">
        <h1 className="text-xl font-semibold tracking-tight">{t("title")}</h1>
        <SectionTabs
          label={t("tabs.label")}
          tabs={[
            { href: "/campaigns", label: t("tabs.campaigns") },
            { href: "/campaigns/products", label: t("tabs.products") },
            { href: "/campaigns/templates", label: t("tabs.templates") },
            { href: "/campaigns/media", label: t("tabs.media") },
          ]}
        />
      </div>
      {children}
    </div>
  );
}
