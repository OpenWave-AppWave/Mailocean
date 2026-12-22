import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowDownLeft, ArrowUpRight } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { CategoryBadge } from "@/components/category-badge";
import { LiveFilterForm } from "@/components/live-filter-form";
import { NativeSelect } from "@/components/native-select";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { withoutQueryValues } from "@/lib/db";
import { type MailboxMessage, MESSAGE_DIRECTIONS, MESSAGE_PERIODS, MESSAGE_TYPES, type MessageFilter, mailboxMessages, parseMessageFilter, WARMUP_MODES } from "@/lib/mailbox-messages";
import { getMailbox } from "@/lib/mailboxes";
import { requireMember } from "@/lib/session";
import { MailboxTabs } from "../tabs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Status dot next to the text, so colour never carries the meaning alone.
const DOT: Record<MailboxMessage["status"], string> = {
  sending: "bg-muted-foreground",
  sent: "bg-success",
  received: "bg-success",
  inbox: "bg-success",
  waiting: "bg-muted-foreground",
  spam: "bg-warning",
  missing: "bg-destructive",
  failed: "bg-destructive",
};

export async function generateMetadata({ params }: PageProps<"/mailboxes/[id]/messages">): Promise<Metadata> {
  const { id } = await params;
  await requireMember();
  const box = UUID.test(id) ? await getMailbox(id) : null;
  return { title: `${box?.email ?? ""} · ${(await getTranslations("mailboxes.messages"))("title")}` };
}

function href(id: string, filter: MessageFilter) {
  const query = new URLSearchParams();
  if (filter.direction) query.set("direction", filter.direction);
  if (filter.type) query.set("type", filter.type);
  if (filter.warmup) query.set("warmup", filter.warmup);
  if (filter.days !== 30) query.set("days", String(filter.days));
  if (filter.page > 1) query.set("page", String(filter.page));
  return query.size ? `/mailboxes/${id}/messages?${query}` : `/mailboxes/${id}/messages`;
}

export default async function MailboxMessagesPage({ params, searchParams }: PageProps<"/mailboxes/[id]/messages">) {
  await requireMember();
  const [{ id }, query] = await Promise.all([params, searchParams]);
  if (!UUID.test(id)) notFound();
  const box = await getMailbox(id);
  if (!box) notFound();
  const filter = parseMessageFilter((key) => {
    const value = query[key];
    return Array.isArray(value) ? value[0] : value;
  });
  const [result, t, format] = await Promise.all([withoutQueryValues(mailboxMessages(id, filter)), getTranslations("mailboxes.messages"), getFormatter()]);
  const filtered = Boolean(filter.direction || filter.type || filter.warmup || filter.days !== 30);
  const clear = `/mailboxes/${id}/messages`;
  // Combinations that can never match get their own explanation instead of a bare "nothing found".
  const empty =
    filter.warmup === "only" && filter.type
      ? "warmupType"
      : filter.direction === "received" && (filter.type === "campaign" || filter.type === "answers")
        ? "receivedType"
        : filter.direction === "sent" && (filter.type === "replies" || filter.type === "bounces")
          ? "sentType"
          : filtered
            ? "filtered"
            : "none";

  const rows = result.rows.map((m) => {
    const Arrow = m.direction === "sent" ? ArrowUpRight : ArrowDownLeft;
    return {
      key: `${m.type}:${m.direction}:${m.id}`,
      time: (
        <time dateTime={m.at.toISOString()} className="whitespace-nowrap tabular-nums">
          {format.dateTime(m.at, { dateStyle: "short", timeStyle: "short" })}
        </time>
      ),
      direction: (
        <span className="inline-flex items-center gap-1 whitespace-nowrap">
          <Arrow aria-hidden className="size-4 shrink-0 text-text-secondary" />
          {t(`directions.${m.direction}`)}
        </span>
      ),
      type: (
        <span className="inline-flex flex-wrap items-center gap-1.5">
          <Badge variant="outline">{m.type === "warmup" && m.warmupAnswer ? t("types.warmupAnswer") : t(`types.${m.type}`)}</Badge>
          {m.type === "reply" && <CategoryBadge category={m.category} />}
        </span>
      ),
      counterpart:
        m.contactId && m.contactEmail ? (
          <Link href={`/contacts/${m.contactId}`} className="underline-offset-2 hover:underline">
            {m.contactEmail}
          </Link>
        ) : m.peerMailboxId && m.peerEmail ? (
          <Link href={`/mailboxes/${m.peerMailboxId}`} className="underline-offset-2 hover:underline">
            {m.peerEmail}
          </Link>
        ) : (
          "—"
        ),
      subject: m.subject || t("noSubject"),
      status: (
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className={`size-1.5 shrink-0 ${DOT[m.status]}`} />
          {m.status === "failed" && m.error ? t("statuses.failedReason", { error: m.error }) : t(`statuses.${m.status}`)}
        </span>
      ),
      links: (
        <span className="inline-flex flex-wrap gap-x-3 gap-y-1">
          {m.campaignId && m.campaignName && (
            <Link href={`/campaigns/${m.campaignId}`} className="underline underline-offset-2">
              {m.campaignName}
            </Link>
          )}
          {m.conversationId && (
            <Link href={`/inbox/${m.conversationId}`} className="underline underline-offset-2">
              {t("conversation")}
            </Link>
          )}
        </span>
      ),
    };
  });
  const columns = ["time", "direction", "type", "counterpart", "subject", "status", "links"] as const;

  return (
    <div className="group/live grid min-w-0 gap-5">
      <PageHeader title={<span className="[overflow-wrap:anywhere]">{box.email}</span>} />
      <MailboxTabs id={id} />
      <LiveFilterForm className="grid grid-cols-2 items-end gap-2 sm:flex sm:flex-wrap" aria-label={t("filters.label")}>
        <FilterSelect id="messages-direction" name="direction" label={t("filters.direction")} value={filter.direction} options={[["", t("filters.all")], ...MESSAGE_DIRECTIONS.map((d): [string, string] => [d, t(`filters.directions.${d}`)])]} />
        <FilterSelect id="messages-type" name="type" label={t("filters.type")} value={filter.type} options={[["", t("filters.all")], ...MESSAGE_TYPES.map((s): [string, string] => [s, t(`filters.types.${s}`)])]} />
        <FilterSelect
          id="messages-warmup"
          name="warmup"
          label={t("filters.warmup")}
          value={filter.warmup}
          options={[["", t("filters.warmupModes.include")], ...WARMUP_MODES.map((w): [string, string] => [w, t(`filters.warmupModes.${w}`)])]}
        />
        <FilterSelect id="messages-days" name="days" label={t("filters.period")} value={String(filter.days)} options={MESSAGE_PERIODS.map((d): [string, string] => [String(d), t("filters.lastDays", { count: d })])} />
        {filtered && (
          <Link href={clear} className="pb-2 text-sm text-text-secondary underline decoration-1 underline-offset-2 hover:text-foreground">
            {t("filters.clear")}
          </Link>
        )}
      </LiveFilterForm>

      <section aria-labelledby="messages-count" className="@container grid min-w-0 gap-3 transition-opacity duration-150 group-has-[[data-pending]]/live:opacity-60">
        <h2 id="messages-count" aria-live="polite" className="text-sm font-medium text-text-secondary tabular-nums">
          {t("count", { count: result.total })}
        </h2>
        {rows.length === 0 ? (
          <div className="grid justify-items-start gap-2 py-6">
            <p className="text-sm">{t(`empty.${empty}`, { days: filter.days })}</p>
            {filtered && (
              <Link href={clear} scroll={false} className={buttonVariants({ variant: "secondary", size: "sm" })}>
                {t("filters.clear")}
              </Link>
            )}
          </div>
        ) : (
          <>
            {/* The table needs 56rem; a narrower panel (phone, tablet, open sidebar) gets the list. */}
            <div className="hidden overflow-x-auto focus-visible:outline-2 @4xl:block" tabIndex={0}>
              <table className="w-full min-w-[56rem] text-sm">
                <caption className="sr-only">{t("caption")}</caption>
                <thead className="text-xs text-text-secondary shadow-[inset_0_-1px_0_var(--foreground)]">
                  <tr>
                    {columns.map((c) => (
                      <th key={c} scope="col" className="px-3 py-2 text-left font-medium first:pl-0">
                        {t(`columns.${c}`)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {rows.map((r) => (
                    <tr key={r.key} className="align-top">
                      <td className="py-2 pr-3">{r.time}</td>
                      <td className="px-3 py-2">{r.direction}</td>
                      <td className="px-3 py-2">{r.type}</td>
                      <td className="px-3 py-2">
                        <div className="max-w-50 truncate">{r.counterpart}</div>
                      </td>
                      <td className="px-3 py-2" title={r.subject}>
                        <div className="max-w-66 truncate">{r.subject}</div>
                      </td>
                      <td className="px-3 py-2">{r.status}</td>
                      <td className="px-3 py-2">{r.links}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <ul className="grid divide-y divide-border @4xl:hidden" aria-label={t("caption")}>
              {rows.map((r) => (
                <li key={r.key} className="grid gap-1.5 py-3 text-sm first:pt-0">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex flex-wrap items-center gap-2">
                      {r.direction}
                      {r.type}
                    </span>
                    <span className="text-text-secondary">{r.time}</span>
                  </div>
                  <p className="font-medium break-words">{r.subject}</p>
                  <div className="min-w-0 break-all">{r.counterpart}</div>
                  <div>{r.status}</div>
                  {r.links}
                </li>
              ))}
            </ul>
          </>
        )}
        {result.pages > 1 && (
          <nav aria-label={t("pagination.label")} className="flex items-center justify-between gap-3 text-sm">
            {result.page > 1 ? <Link href={href(id, { ...filter, page: result.page - 1 })}>{t("pagination.previous")}</Link> : <span />}
            <span className="tabular-nums text-text-secondary">{t("pagination.page", { page: result.page, pages: result.pages })}</span>
            {result.page < result.pages ? <Link href={href(id, { ...filter, page: result.page + 1 })}>{t("pagination.next")}</Link> : <span />}
          </nav>
        )}
      </section>
    </div>
  );
}

function FilterSelect({ id, name, label, value, options }: { id: string; name: string; label: string; value?: string; options: [string, string][] }) {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <NativeSelect id={id} name={name} defaultValue={value ?? ""} className="w-full sm:w-auto sm:max-w-48">
        {options.map(([v, text]) => (
          <option key={v} value={v}>
            {text}
          </option>
        ))}
      </NativeSelect>
    </div>
  );
}
