import { getTranslations } from "next-intl/server";
import { SectionTabs } from "@/components/section-tabs";

export async function MailboxTabs({ id }: { id: string }) {
  const t = await getTranslations("stats.tabs");
  return (
    <SectionTabs
      label={t("mailbox")}
      tabs={[
        { href: `/mailboxes/${id}`, label: t("settings") },
        { href: `/mailboxes/${id}/stats`, label: t("stats") },
      ]}
    />
  );
}
