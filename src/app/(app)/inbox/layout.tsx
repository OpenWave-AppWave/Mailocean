import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { SectionTabs } from "@/components/section-tabs";

export default async function InboxLayout({ children }: { children: ReactNode }) {
  const t = await getTranslations("inbox");
  return (
    <div className="grid gap-6">
      <div className="grid gap-3">
        <h1 className="text-xl font-semibold tracking-tight">{t("title")}</h1>
        <SectionTabs
          label={t("tabs.label")}
          tabs={[
            { href: "/inbox", label: t("tabs.replies") },
            { href: "/inbox/leads", label: t("tabs.leads") },
          ]}
        />
      </div>
      {children}
    </div>
  );
}
