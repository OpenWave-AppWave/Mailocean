import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { SectionTabs } from "@/components/section-tabs";

export default async function ContactsLayout({ children }: { children: ReactNode }) {
  const t = await getTranslations("contacts");
  return (
    <div className="grid gap-6">
      <div className="grid gap-3">
        <h1 className="text-xl font-semibold tracking-tight">{t("title")}</h1>
        <SectionTabs
          label={t("tabs.label")}
          tabs={[
            { href: "/contacts", label: t("tabs.contacts") },
            { href: "/contacts/lists", label: t("tabs.lists") },
            { href: "/contacts/import", label: t("tabs.import") },
            { href: "/contacts/blocklist", label: t("tabs.blocklist") },
          ]}
        />
      </div>
      {children}
    </div>
  );
}
