import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { SectionTabs } from "@/components/section-tabs";

export default async function ProspectsLayout({ children }: { children: ReactNode }) {
  const t = await getTranslations("prospects");
  return (
    <div className="grid gap-6">
      <div className="grid gap-3">
        <h1 className="text-xl font-semibold tracking-tight">{t("title")}</h1>
        <SectionTabs
          label={t("tabs.label")}
          tabs={[
            { href: "/prospects", label: t("tabs.apollo") },
            { href: "/prospects/maps", label: t("tabs.maps") },
          ]}
        />
      </div>
      <p className="max-w-3xl rounded-md border border-border bg-muted/50 p-3 text-xs text-text-secondary">{t("consent")}</p>
      {children}
    </div>
  );
}
