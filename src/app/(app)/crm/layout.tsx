import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { SectionTabs } from "@/components/section-tabs";

export default async function CrmLayout({ children }: { children: ReactNode }) {
  const t = await getTranslations("crm");
  return (
    <div className="grid gap-6">
      <div className="grid gap-3">
        <h1 className="text-xl font-semibold tracking-tight">{t("title")}</h1>
        <SectionTabs
          label={t("tabs.label")}
          tabs={[
            { href: "/crm", label: t("tabs.board") },
            { href: "/crm/tasks", label: t("tabs.tasks") },
          ]}
        />
      </div>
      {children}
    </div>
  );
}
