import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { PageHeader } from "@/components/page-header";
import { SectionTabs } from "@/components/section-tabs";

export default async function ProspectsLayout({ children }: { children: ReactNode }) {
  const t = await getTranslations("prospects");
  return (
    <div className="grid gap-6">
      <div className="grid gap-4">
        <PageHeader title={t("title")} />
        <SectionTabs
          label={t("tabs.label")}
          tabs={[
            { href: "/prospects", label: t("tabs.apollo") },
            { href: "/prospects/maps", label: t("tabs.maps") },
          ]}
        />
      </div>
      <p className="max-w-[68ch] text-xs text-muted-foreground">{t("consent")}</p>
      {children}
    </div>
  );
}
