import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { SectionTabs } from "@/components/section-tabs";
import { PageHeader } from "@/components/page-header";

export default async function CrmLayout({ children }: { children: ReactNode }) {
  const t = await getTranslations("crm");
  return (
    <div className="grid gap-6">
      <div className="grid gap-3">
        <PageHeader title={t("title")} />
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
