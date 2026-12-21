import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/page-header";
import { requireMember } from "@/lib/session";
import { NewMailboxForm } from "./new-mailbox-form";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("mailboxes.new"))("title") };
}

const CODE = /^[a-z_]{2,40}$/;

export default async function NewMailboxPage({ searchParams }: PageProps<"/mailboxes/new">) {
  const [, t, params] = await Promise.all([requireMember(), getTranslations("mailboxes.new"), searchParams]);
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
  const microsoft = one(params.microsoft);
  return (
    <div className="grid max-w-work gap-6">
      <PageHeader title={t("title")} />
      <section className="surface-panel max-w-2xl p-5">
        <NewMailboxForm initialEmail={one(params.email).slice(0, 254)} microsoftError={CODE.test(microsoft) && microsoft !== "ok" ? microsoft : undefined} />
      </section>
    </div>
  );
}
