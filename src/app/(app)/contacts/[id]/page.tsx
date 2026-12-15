import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { getContact, listLists } from "@/lib/contacts";
import { withoutQueryValues } from "@/lib/db";
import { contactHistory } from "@/lib/sending";
import Link from "next/link";
import { CheckSquare, Inbox, ListTodo, MessageSquareText, Reply, Send, Shuffle, StickyNote } from "lucide-react";
import { activeMembers, leadDetails, todayIn } from "@/lib/crm";
import { requireMember } from "@/lib/session";
import { LeadPanel } from "../../crm/lead-panel";
import { ContactForm, DeleteContact } from "../contact-form";
import { ContactStatus } from "../status-badge";
import { BlobAvatar } from "@/components/blob-avatar";
import { MorphName } from "@/components/morph-name";
import { contactTimeZone } from "@/lib/time-zones";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function generateMetadata({ params }: PageProps<"/contacts/[id]">): Promise<Metadata> {
  await requireMember();
  const { id } = await params;
  return { title: UUID.test(id) ? ((await getContact(id))?.email ?? "") : "" };
}

const TIMELINE_ICONS = { sent: Send, answer: Reply, reply: MessageSquareText, auto_reply: Inbox, bounce: Inbox, note: StickyNote, task: ListTodo, task_done: CheckSquare, stage: Shuffle } as const;

export default async function ContactPage({ params }: PageProps<"/contacts/[id]">) {
  const { user } = await requireMember();
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const [contact, lists, history, lead, members, t, tCrm, format] = await Promise.all([
    getContact(id),
    listLists(),
    withoutQueryValues(contactHistory(id)),
    withoutQueryValues(leadDetails(id)),
    activeMembers(),
    getTranslations("contacts"),
    getTranslations("crm"),
    getFormatter(),
  ]);
  if (!contact || !lead) notFound();
  const zone = contactTimeZone(contact.customFields);
  return (
    <div className="grid max-w-3xl gap-5">
    <section aria-labelledby="contact-title" className="glass-dense grid gap-4 rounded-lg p-5">
      <div className="grid gap-1">
        <div className="flex flex-wrap items-center gap-3">
          <BlobAvatar seed={contact.id} label={[contact.firstName, contact.lastName].filter(Boolean).join(" ") || contact.email} size={40} />
          <h2 id="contact-title" className="min-w-0 max-w-full truncate text-base font-semibold">
            <MorphName name={`contact-${contact.id}`}>{contact.email}</MorphName>
          </h2>
          <ContactStatus status={contact.blocked ? "blocked" : contact.emailStatus} verification={contact.verification} />
        </div>
        <p className="text-sm text-text-secondary">
          {t(contact.importFile ? "addedFromImport" : "addedBy", {
            date: format.dateTime(contact.createdAt, { dateStyle: "medium" }),
            name: contact.createdBy,
            file: contact.importFile ?? "",
          })}
        </p>
        <p className="text-sm text-text-secondary">
          {zone
            ? t("timeZone.known", { zone: zone.zone, source: zone.source, time: format.dateTime(new Date(), { timeZone: zone.zone, hour: "2-digit", minute: "2-digit" }) })
            : t("timeZone.unknown")}
          {contact.verifiedAt && ` · ${t(`verification.${contact.verification ?? "ok"}`, { date: format.dateTime(contact.verifiedAt, { dateStyle: "medium" }) })}`}
        </p>
      </div>
      <ContactForm
        contactId={contact.id}
        lists={lists.map((l) => ({ id: l.id, name: l.name }))}
        timeZones={Intl.supportedValuesOf("timeZone")}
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
    <section aria-labelledby="contact-lead" className="glass-dense grid gap-4 rounded-lg p-5">
      <h2 id="contact-lead" className="text-base font-semibold">
        {tCrm("lead")}
      </h2>
      <LeadPanel
        contactId={contact.id}
        stage={lead.stage ?? ""}
        ownerId={lead.ownerId ?? ""}
        value={lead.value}
        members={members}
        me={user.id}
        today={todayIn()}
        tasks={lead.tasks}
        notes={lead.notes}
      />
    </section>
    {lead.timeline.length > 0 && (
      <section aria-labelledby="contact-activity" className="glass-dense grid gap-3 rounded-lg p-5">
        <h2 id="contact-activity" className="text-base font-semibold">
          {tCrm("activity.title")}
        </h2>
        <ol className="grid gap-3">
          {lead.timeline.map((entry) => {
            const Icon = TIMELINE_ICONS[entry.kind];
            const title =
              entry.kind === "stage"
                ? tCrm("activity.stage", { to: entry.title ? tCrm(`stages.${entry.title}`) : tCrm("none") })
                : entry.kind === "task"
                  ? tCrm("activity.task", { title: entry.title, date: format.dateTime(new Date(`${entry.detail}T12:00:00Z`), { day: "numeric", month: "short" }) })
                  : entry.title || tCrm("activity.noSubject");
            const body = (
              <>
                <span className="grid size-7 shrink-0 place-items-center rounded-full bg-muted text-text-secondary">
                  <Icon aria-hidden="true" className="size-3.5" />
                </span>
                <span className="grid min-w-0 gap-0.5">
                  <span className="text-xs text-text-secondary">
                    {tCrm(`activity.kinds.${entry.kind}`)}
                    {entry.actor && ` · ${entry.actor}`} · <span className="tabular-nums">{format.dateTime(entry.at, { dateStyle: "medium", timeStyle: "short" })}</span>
                  </span>
                  <span className="line-clamp-2 text-sm [overflow-wrap:anywhere]">{title}</span>
                  {entry.detail && entry.kind !== "task" && entry.kind !== "stage" && <span className="truncate text-xs text-muted-foreground">{entry.detail}</span>}
                </span>
              </>
            );
            return (
              <li key={`${entry.kind}-${entry.id}`}>
                {["reply", "auto_reply", "bounce"].includes(entry.kind) ? (
                  <Link href={`/inbox/${entry.id}`} className="flex gap-3 rounded-md p-1 transition-colors hover:bg-accent/60">
                    {body}
                  </Link>
                ) : (
                  <div className="flex gap-3 p-1">{body}</div>
                )}
              </li>
            );
          })}
        </ol>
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
