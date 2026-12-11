import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { getContact, listLists } from "@/lib/contacts";
import { requireMember } from "@/lib/session";
import { ContactForm, DeleteContact } from "../contact-form";
import { ContactStatus } from "../status-badge";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function generateMetadata({ params }: PageProps<"/contacts/[id]">): Promise<Metadata> {
  await requireMember();
  const { id } = await params;
  return { title: UUID.test(id) ? ((await getContact(id))?.email ?? "") : "" };
}

export default async function ContactPage({ params }: PageProps<"/contacts/[id]">) {
  await requireMember();
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const [contact, lists, t, format] = await Promise.all([getContact(id), listLists(), getTranslations("contacts"), getFormatter()]);
  if (!contact) notFound();
  return (
    <section aria-labelledby="contact-title" className="glass-dense grid max-w-3xl gap-4 rounded-lg p-5">
      <div className="grid gap-1">
        <div className="flex flex-wrap items-center gap-3">
          <h2 id="contact-title" className="truncate text-base font-semibold">
            {contact.email}
          </h2>
          <ContactStatus status={contact.blocked ? "blocked" : contact.emailStatus} />
        </div>
        <p className="text-sm text-text-secondary">
          {t(contact.importFile ? "addedFromImport" : "addedBy", {
            date: format.dateTime(contact.createdAt, { dateStyle: "medium" }),
            name: contact.createdBy,
            file: contact.importFile ?? "",
          })}
        </p>
      </div>
      <ContactForm
        contactId={contact.id}
        lists={lists.map((l) => ({ id: l.id, name: l.name }))}
        initial={{
          email: contact.email,
          firstName: contact.firstName ?? "",
          lastName: contact.lastName ?? "",
          company: contact.company ?? "",
          title: contact.title ?? "",
          website: contact.website ?? "",
          phone: contact.phone ?? "",
          custom: Object.entries(contact.customFields).map(([key, value]) => ({ key, value })),
          listIds: contact.listIds,
        }}
      />
      <DeleteContact contactId={contact.id} email={contact.email} />
    </section>
  );
}
