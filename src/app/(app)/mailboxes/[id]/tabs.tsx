import { getTranslations } from "next-intl/server";
import { SectionTabs } from "@/components/section-tabs";

export async function MailboxTabs({ id }: { id: string }) {
  const [t, tm] = await Promise.all([getTranslations("stats.tabs"), getTranslations("mailboxes.messages")]);
  return (
    <SectionTabs
      label={t("mailbox")}
      tabs={[
        { href: `/mailboxes/${id}`, label: t("settings") },
        { href: `/mailboxes/${id}/stats`, label: t("stats") },
        { href: `/mailboxes/${id}/messages`, label: tm("tab") },
      ]}
    />
  );
}
