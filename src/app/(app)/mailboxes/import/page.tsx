import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/page-header";
import { requireMember } from "@/lib/session";
import { MailboxImport } from "./mailbox-import";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("mailboxes.import"))("title") };
}

export default async function MailboxImportPage() {
  const [, t] = await Promise.all([requireMember(), getTranslations("mailboxes.import")]);
  return (
    <div className="grid max-w-work gap-6">
      <PageHeader title={t("title")} />
      <MailboxImport />
    </div>
  );
}
