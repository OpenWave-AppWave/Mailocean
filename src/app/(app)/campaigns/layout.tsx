import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { PageHeader } from "@/components/page-header";
import { SectionTabs } from "@/components/section-tabs";

export default async function CampaignsLayout({ children }: { children: ReactNode }) {
  const [t, th] = await Promise.all([getTranslations("campaigns"), getTranslations("pageHeader")]);
  return (
    <div className="grid gap-6">
      <div className="grid gap-4">
        <PageHeader title={t("title")} description={th("campaigns")} />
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
