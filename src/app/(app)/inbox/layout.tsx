import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";

export default async function InboxLayout({ children }: { children: ReactNode }) {
  const t = await getTranslations("inbox");
  return (
    <div className="grid gap-6">
      <h1 className="text-xl font-semibold tracking-tight">{t("title")}</h1>
      {children}
    </div>
  );
}
