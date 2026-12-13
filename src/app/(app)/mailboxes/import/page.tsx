import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { requireMember } from "@/lib/session";
import { MailboxImport } from "./mailbox-import";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("mailboxes.import"))("title") };
}

export default async function MailboxImportPage() {
  const [, t] = await Promise.all([requireMember(), getTranslations("mailboxes.import")]);
  return (
    <div className="grid max-w-4xl gap-6">
      <h1 className="text-xl font-semibold tracking-tight">{t("title")}</h1>
      <MailboxImport />
    </div>
  );
}
