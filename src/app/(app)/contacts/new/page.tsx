import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { listLists } from "@/lib/contacts";
import { requireMember } from "@/lib/session";
import { ContactForm } from "../contact-form";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("contacts"))("add") };
}

export default async function NewContactPage() {
  await requireMember();
  const [lists, t] = await Promise.all([listLists(), getTranslations("contacts")]);
  return (
    <section aria-labelledby="new-contact" className="glass-dense grid max-w-3xl gap-4 rounded-lg p-5">
      <h2 id="new-contact" className="text-base font-semibold">
        {t("add")}
      </h2>
      <ContactForm
        contactId={null}
        lists={lists.map((l) => ({ id: l.id, name: l.name }))}
        initial={{ email: "", firstName: "", lastName: "", company: "", title: "", website: "", phone: "", custom: [], listIds: [] }}
      />
    </section>
  );
}
