import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { getContact, listLists } from "@/lib/contacts";
import { withoutQueryValues } from "@/lib/db";
import { contactReplies } from "@/lib/replies";
import { contactHistory } from "@/lib/sending";
import Link from "next/link";
import { CategoryBadge } from "@/components/category-badge";
import { LeadStatusSelect } from "../../inbox/leads/lead-status-select";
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
  const [contact, lists, history, replies, t, tInbox, format] = await Promise.all([
    getContact(id),
    listLists(),
    withoutQueryValues(contactHistory(id)),
    withoutQueryValues(contactReplies(id)),
    getTranslations("contacts"),
    getTranslations("inbox"),
    getFormatter(),
  ]);
  if (!contact) notFound();
  return (
    <div className="grid max-w-3xl gap-5">
    <section aria-labelledby="contact-title" className="glass-dense grid gap-4 rounded-lg p-5">
      <div className="grid gap-1">
        <div className="flex flex-wrap items-center gap-3">
          <h2 id="contact-title" className="truncate text-base font-semibold">
            {contact.email}
          </h2>
          <ContactStatus status={contact.blocked ? "blocked" : contact.emailStatus} />
          <LeadStatusSelect contactId={contact.id} status={contact.leadStatus ?? ""} label={tInbox("leadStatus")} />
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
    {replies.length > 0 && (
      <section aria-labelledby="contact-replies" className="glass-dense grid gap-3 rounded-lg p-5">
        <h2 id="contact-replies" className="text-base font-semibold">
          {tInbox("contactReplies")}
        </h2>
        <ul className="grid gap-2">
          {replies.map((r) => (
            <li key={r.id}>
              <Link href={`/inbox/${r.id}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-border p-3 transition-colors hover:bg-accent/60">
                {r.kind === "reply" ? <CategoryBadge category={r.category} /> : <span className="text-xs text-text-secondary">{tInbox(`kinds.${r.kind}`)}</span>}
                <span className="min-w-0 flex-1 truncate text-sm">{r.summary ?? r.subject}</span>
                <span className="text-xs text-text-secondary tabular-nums">{format.dateTime(r.receivedAt, { dateStyle: "short", timeStyle: "short" })}</span>
              </Link>
            </li>
          ))}
        </ul>
      </section>
    )}
    <section aria-labelledby="contact-history" className="glass-dense grid gap-3 rounded-lg p-5">
      <h2 id="contact-history" className="text-base font-semibold">
        {t("history.title")}
      </h2>
      {history.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("history.empty")}</p>
      ) : (
        <ol className="grid gap-3">
          {history.map((m) => (
            <li key={m.id} className="grid gap-1 rounded-md border border-border p-3">
              <p className="text-sm font-medium">{m.subject}</p>
              <p className="text-xs text-text-secondary">
                {m.stepIndex === null
                  ? t("history.handMeta", { member: m.sentBy ?? "—", mailbox: m.mailbox ?? "—", date: format.dateTime(m.sentAt, { dateStyle: "medium", timeStyle: "short" }) })
                  : t("history.meta", {
                      campaign: m.campaign ?? "—",
                      step: m.stepIndex + 1,
                      mailbox: m.mailbox ?? "—",
                      date: format.dateTime(m.sentAt, { dateStyle: "medium", timeStyle: "short" }),
                    })}
                {m.status === "failed" && <span className="text-destructive"> · {t("history.failed", { error: m.error ?? "" })}</span>}
              </p>
              <details>
                <summary className="cursor-pointer text-xs text-text-secondary">{t("history.body")}</summary>
                <div className="mt-2 rounded-md bg-muted/50 p-3 text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">{m.body}</div>
              </details>
            </li>
          ))}
        </ol>
      )}
    </section>
    </div>
  );
}
