import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { SteadyList } from "@/components/steady-list";
import { withoutQueryValues } from "@/lib/db";
import { type Decision, listDecisions } from "@/lib/decisions";
import { requireMember } from "@/lib/session";
import { Decide } from "./decide";

export async function generateMetadata(): Promise<Metadata> {
  await requireMember();
  return { title: (await getTranslations("decisions"))("title") };
}

export default async function DecisionsPage() {
  await requireMember();
  const [{ items, total, members }, t, tCrm, format] = await Promise.all([withoutQueryValues(listDecisions()), getTranslations("decisions"), getTranslations("crm"), getFormatter()]);
  const money = (value: number | null) => (value === null ? t("none") : format.number(value, { style: "currency", currency: "PLN", maximumFractionDigits: 0 }));
  const day = (value: string) => format.dateTime(new Date(`${value}T12:00:00Z`), { dateStyle: "medium" });
  /** What will be there after an approval, next to what is there now. */
  const changes = ({ wish, contact }: Decision): { label: string; before?: string; after: string }[] => {
    if (!wish || wish.kind === "erasure") return [];
    if (wish.kind === "note") return [{ label: t("note"), after: wish.input.text }];
    if (wish.kind === "task")
      return [
        { label: t("task"), after: wish.input.title },
        { label: t("dueOn"), after: day(wish.input.dueOn) },
        { label: t("assignee"), after: members.get(wish.input.assigneeId) ?? t("formerMember") },
      ];
    const { stage, valueMinor, ownerId } = wish.input;
    return [
      ...(stage ? [{ label: t("stage"), before: contact.stage ? tCrm(`stages.${contact.stage}`) : t("none"), after: tCrm(`stages.${stage}`) }] : []),
      ...(valueMinor !== undefined ? [{ label: t("value"), before: money(contact.value), after: money(valueMinor / 100) }] : []),
      ...(ownerId ? [{ label: t("owner"), before: contact.owner ?? t("none"), after: members.get(ownerId) ?? t("formerMember") }] : []),
    ];
  };
  return (
    <div className="grid gap-6">
      <PageHeader title={t("title")} description={t("intro")} />
      {items.length === 0 ? (
        <EmptyState title={t("empty")} description={t("emptyBody")} />
      ) : (
        <>
          <SteadyList>
            <ul aria-label={t("title")} className="surface-panel grid divide-y divide-border">
              {items.map((d) => (
                <li key={d.id} className="grid gap-3 p-4">
                  <div className="grid gap-0.5">
                    <h2 className="text-sm font-medium [overflow-wrap:anywhere]">
                      {t(`kinds.${d.wish?.kind ?? "gone"}`)}:{" "}
                      <Link href={`/contacts/${d.contact.id}`} className="underline decoration-text-decor underline-offset-4 hover:decoration-current">
                        {d.contact.name}
                      </Link>
                    </h2>
                    <p className="text-xs text-muted-foreground">{t(d.wish?.kind === "erasure" ? "fromApp" : "from", { name: d.from, at: format.dateTime(d.at, { dateStyle: "medium", timeStyle: "short" }), until: format.dateTime(d.expiresAt, { dateStyle: "medium" }) })}</p>
                  </div>
                  {d.wish?.kind === "erasure" ? (
                    <p className="max-w-prose text-sm">{t("erasure", { app: d.from })}</p>
                  ) : d.wish ? (
                    <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[8rem_minmax(0,1fr)]">
                      {changes(d).map((c) => (
                        <div key={c.label} className="contents">
                          <dt className="text-text-secondary">{c.label}</dt>
                          <dd className="max-w-prose whitespace-pre-wrap [overflow-wrap:anywhere]">{c.before === undefined ? c.after : t("change", { before: c.before, after: c.after })}</dd>
                        </div>
                      ))}
                    </dl>
                  ) : (
                    <p className="text-sm text-text-secondary">{t("gone")}</p>
                  )}
                  {d.wish && d.changed && <p className="text-sm text-text-secondary">{t("changed")}</p>}
                  <Decide id={d.id} version={d.version} name={d.contact.name} possible={d.wish !== null} erasure={d.wish?.kind === "erasure"} />
                </li>
              ))}
            </ul>
          </SteadyList>
          {total > items.length && <p className="text-sm text-text-secondary">{t("more", { count: total - items.length })}</p>}
        </>
      )}
    </div>
  );
}
