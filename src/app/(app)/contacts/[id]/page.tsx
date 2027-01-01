import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { getContact, listLists } from "@/lib/contacts";
import { withoutQueryValues } from "@/lib/db";
import { contactHistory } from "@/lib/sending";
import Link from "next/link";
import { activeMembers, leadDetails, todayIn } from "@/lib/crm";
import { enrolmentBasis } from "@/lib/connect/enroll";
import { handoverStates } from "@/lib/connect/handover";
import { shownOrigin } from "@/lib/origin";
import { requireMember } from "@/lib/session";
import { NewsletterOnly } from "./newsletter-only";
import { LeadPanel } from "../../crm/lead-panel";
import { ContactForm, DeleteContact } from "../contact-form";
import { ContactStatus } from "../status-badge";
import { BlobAvatar } from "@/components/blob-avatar";
import { MorphName } from "@/components/morph-name";
import { Facts } from "@/components/facts";
import { STAGE_VARIANT } from "@/components/lead-stage";
import { TimelineList } from "@/components/timeline-list";
import { contactTimeZone } from "@/lib/time-zones";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function generateMetadata({ params }: PageProps<"/contacts/[id]">): Promise<Metadata> {
  await requireMember();
  const { id } = await params;
  return { title: UUID.test(id) ? ((await getContact(id))?.email ?? "") : "" };
}

// The mark per event kind on the timeline rail; a stage change takes its stage's colour instead.
const TIMELINE_MARKS = { sent: "system", answer: "contact", reply: "contact", auto_reply: "system", bounce: "danger", junk: "danger", note: "note", task: "neutral", task_done: "neutral", stage: "system", value: "system", owner: "system" } as const;

export default async function ContactPage({ params }: PageProps<"/contacts/[id]">) {
  const { user } = await requireMember();
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const [contact, lists, history, lead, handovers, basis, members, t, tCrm, tOrigin, format] = await Promise.all([
    getContact(id),
    listLists(),
    withoutQueryValues(contactHistory(id)),
    withoutQueryValues(leadDetails(id, { withJunk: true })),
    handoverStates([id]),
    enrolmentBasis(id),
    activeMembers(),
    getTranslations("contacts"),
    getTranslations("crm"),
    getTranslations("origin"),
    getFormatter(),
  ]);
  if (!contact || !lead) notFound();
  const origin = shownOrigin(contact);
  const zone = contactTimeZone(contact.customFields);
  const when = (at: Date) => format.dateTime(at, { dateStyle: "medium", timeStyle: "short" });
  return (
    <div className="grid max-w-work gap-10">
    <section aria-labelledby="contact-title" className="surface-panel grid gap-5 p-5">
      <div className="grid gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <BlobAvatar seed={contact.id} label={[contact.firstName, contact.lastName].filter(Boolean).join(" ") || contact.email} size={40} />
          <h2 id="contact-title" className="min-w-0 max-w-full truncate text-base font-medium">
            <MorphName name={`contact-${contact.id}`}>{contact.email}</MorphName>
          </h2>
          <ContactStatus status={contact.blocked ? "blocked" : contact.emailStatus} verification={contact.verification} />
        </div>
        <Facts
          items={[
            {
              key: "added",
              label: t("facts.added"),
              value: t(contact.importFile ? "addedFromImport" : "addedBy", {
                date: format.dateTime(contact.createdAt, { dateStyle: "medium" }),
                name: contact.createdBy ?? (origin ? tOrigin(origin.kind, { name: origin.name }) : t("signedUp")),
                file: contact.importFile ?? "",
              }),
            },
            ...(contact.coldAllowedAt ? [{ key: "cold", label: t("newsletterOnly.allowedLabel"), value: t("newsletterOnly.allowedBy", { name: contact.coldAllowedBy ?? "—", date: format.dateTime(contact.coldAllowedAt, { dateStyle: "medium", timeStyle: "short" }) }) }] : []),
            ...basis.map((b, i) => ({
              key: `basis-${i}`,
              label: t("facts.basis"),
              value: t("basis", { campaign: b.campaign, by: b.by ?? "—", app: b.app ?? "—", date: b.at ? format.dateTime(b.at, { dateStyle: "medium", timeStyle: "short" }) : "—" }),
            })),
            {
              key: "zone",
              label: t("facts.timeZone"),
              value: zone
                ? t("timeZone.known", { zone: zone.zone, source: zone.source, time: format.dateTime(new Date(), { timeZone: zone.zone, hour: "2-digit", minute: "2-digit" }) })
                : t("timeZone.unknown"),
            },
            ...(contact.verifiedAt
              ? [{ key: "verification", label: t("facts.verification"), value: t(`verification.${contact.verification ?? "ok"}`, { date: format.dateTime(contact.verifiedAt, { dateStyle: "medium" }) }) }]
              : []),
          ]}
        />
        {contact.newsletterOnly && <NewsletterOnly contactId={contact.id} />}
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
    <section aria-labelledby="contact-lead" className="grid gap-4">
      <h2 id="contact-lead" className="text-base font-medium">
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
        handover={handovers?.get(id) ?? null}
        name={[contact.firstName, contact.lastName].filter(Boolean).join(" ") || contact.email}
      />
    </section>
    {lead.timeline.length > 0 && (
      <section aria-labelledby="contact-activity" className="grid gap-4">
        <h2 id="contact-activity" className="text-base font-medium">
          {tCrm("activity.title")}
        </h2>
        <TimelineList
          label={tCrm("activity.title")}
          items={lead.timeline.map((entry) => {
            const title =
              entry.kind === "stage"
                ? tCrm("activity.stage", { to: entry.title ? tCrm(`stages.${entry.title}`) : tCrm("none") })
                : entry.kind === "task"
                  ? tCrm("activity.task", { title: entry.title, date: format.dateTime(new Date(`${entry.detail}T12:00:00Z`), { day: "numeric", month: "short" }) })
                  : entry.kind === "value"
                    ? tCrm("activity.value", { value: entry.title ? format.number(Number(entry.title), { style: "currency", currency: "PLN", maximumFractionDigits: 0 }) : "—" })
                    : entry.kind === "owner"
                      ? tCrm("activity.owner", { name: entry.title || "—" })
                      : entry.title || tCrm("activity.noSubject");
            const stage = entry.kind === "stage" && entry.title ? STAGE_VARIANT[entry.title as keyof typeof STAGE_VARIANT] : undefined;
            const marker = stage ?? TIMELINE_MARKS[entry.kind];
            const kind = (
              <span className="block text-xs text-muted-foreground">
                {tCrm(`activity.kinds.${entry.kind}`)}
                {entry.actor && `, ${entry.actor}`}
                {entry.unconfirmed && `, ${tCrm("activity.unconfirmed")}`}
                {entry.origin && `, ${tOrigin(entry.origin.kind, { name: entry.origin.name })}`}
              </span>
            );
            const note = entry.kind === "note";
            const line = <span className="line-clamp-2 [overflow-wrap:anywhere]">{title}</span>;
            return {
              id: `${entry.kind}-${entry.id}`,
              at: new Date(entry.at).toISOString(),
              time: when(entry.at),
              marker,
              title: (
                <>
                  {kind}
                  {note ? null : ["reply", "auto_reply", "bounce", "junk"].includes(entry.kind) ? (
                    <Link href={`/inbox/${entry.id}`} className="underline-offset-2 hover:underline">
                      {line}
                    </Link>
                  ) : (
                    line
                  )}
                  {entry.detail && entry.kind !== "task" && entry.kind !== "stage" && <span className="block truncate text-xs text-muted-foreground">{entry.detail}</span>}
                </>
              ),
              comment: note ? entry.title : undefined,
            };
          })}
        />
      </section>
    )}
    <section aria-labelledby="contact-history" className="grid gap-4">
      <h2 id="contact-history" className="text-base font-medium">
        {t("history.title")}
      </h2>
      {history.length === 0 ? (
        <p className="text-sm text-text-secondary">{t("history.empty")}</p>
      ) : (
        <ol className="grid gap-3">
          {history.map((m) => (
            <li key={m.id} className="surface-panel grid gap-1 p-4">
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
                {m.status === "failed" && <span className="block text-destructive">{t("history.failed", { error: m.error ?? "" })}</span>}
              </p>
              <details>
                <summary className="cursor-pointer text-xs text-text-secondary">{t("history.body")}</summary>
                <div className="mt-2 max-w-[68ch] bg-muted p-3 text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">{m.body}</div>
              </details>
            </li>
          ))}
        </ol>
      )}
    </section>
    </div>
  );
}
