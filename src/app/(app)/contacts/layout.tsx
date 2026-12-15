import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { PageHeader } from "@/components/page-header";
import { SectionTabs } from "@/components/section-tabs";

export default async function ContactsLayout({ children }: { children: ReactNode }) {
  const [t, th] = await Promise.all([getTranslations("contacts"), getTranslations("pageHeader")]);
  return (
    <div className="grid gap-6">
      <div className="grid gap-4">
        <PageHeader title={t("title")} description={th("contacts")} />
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
