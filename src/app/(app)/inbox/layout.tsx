import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { PageHeader } from "@/components/page-header";

export default async function InboxLayout({ children }: { children: ReactNode }) {
  const t = await getTranslations("inbox");
  return (
    <div className="grid gap-6">
      <PageHeader title={t("title")} />
      {children}
    </div>
  );
}
