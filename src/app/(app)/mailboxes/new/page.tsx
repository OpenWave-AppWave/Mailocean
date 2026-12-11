import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { requireMember } from "@/lib/session";
import { NewMailboxForm } from "./new-mailbox-form";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("mailboxes.new"))("title") };
}

export default async function NewMailboxPage() {
  const [, t] = await Promise.all([requireMember(), getTranslations("mailboxes.new")]);
  return (
    <div className="grid max-w-2xl gap-6">
      <h1 className="text-xl font-semibold tracking-tight">{t("title")}</h1>
      <section className="glass-dense rounded-lg p-5">
        <NewMailboxForm />
      </section>
    </div>
  );
}
