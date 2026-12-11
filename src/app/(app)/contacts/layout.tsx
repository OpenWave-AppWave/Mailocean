import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { ContactsNav } from "./contacts-nav";

export default async function ContactsLayout({ children }: { children: ReactNode }) {
  const t = await getTranslations("contacts");
  return (
    <div className="grid gap-6">
      <div className="grid gap-3">
        <h1 className="text-xl font-semibold tracking-tight">{t("title")}</h1>
        <ContactsNav />
      </div>
      {children}
    </div>
  );
}
