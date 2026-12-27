import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { LiveFilterForm } from "@/components/live-filter-form";
import { NativeSelect } from "@/components/native-select";
import { PageHeader } from "@/components/page-header";
import { buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { SteadyList } from "@/components/steady-list";
import { addressQuery, toStorable } from "@/lib/contact-import";
import { withoutQueryValues } from "@/lib/db";
import { getMailingList, SUBSCRIBER_FILTERS, type SubscriberFilter, subscribers } from "@/lib/mailing/subscribers";
import { requireMember } from "@/lib/session";
import { AddPeople } from "./add-people";
import { DeleteList, RemoveSubscriber } from "./delete-list";
import { ListForm } from "./list-form";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DOT = { active: "bg-success", stopped: "bg-warning", unsubscribed: "bg-muted-foreground" } as const;

export async function generateMetadata({ params }: PageProps<"/marketing/subscribers/[id]">): Promise<Metadata> {
  await requireMember();
  const { id } = await params;
  return { title: UUID.test(id) ? ((await getMailingList(id))?.name ?? "") : "" };
}

export default async function ListPage({ params, searchParams }: PageProps<"/marketing/subscribers/[id]">) {
  await requireMember();
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const list = UUID.test(id) ? await getMailingList(id) : null;
  if (!list) notFound();
  const q = typeof query.q === "string" ? addressQuery(toStorable(query.q).slice(0, 200)) : "";
  const filter: SubscriberFilter = { q: q || undefined, status: SUBSCRIBER_FILTERS.find((s) => s === query.status), page: Math.min(100_000, Math.max(1, Math.trunc(Number(query.page)) || 1)) };
  const [{ rows, total, pages }, t, format] = await Promise.all([withoutQueryValues(subscribers(id, filter)), getTranslations("marketing.subscribers"), getFormatter()]);
  const filtered = Boolean(filter.q || filter.status);
  const base = `/marketing/subscribers/${id}`;
  const href = (page: number) => `${base}?${new URLSearchParams({ ...(filter.q && { q: filter.q }), ...(filter.status && { status: filter.status }), page: String(page) })}`;
  const day = (at: Date) => format.dateTime(at, { dateStyle: "medium" });
  return (
    <div className="group/live grid max-w-work min-w-0 gap-10">
      <PageHeader title={<span className="[overflow-wrap:anywhere]">{list.name}</span>} description={t("ofBrand", { brand: list.brand.name })} actions={<DeleteList id={id} name={list.name} />} />

      <section aria-labelledby="people-title" className="@container grid min-w-0 gap-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h2 id="people-title" className="text-base font-medium">
            {t("people")}
          </h2>
          {(total > 0 || filtered) && (
            <a href={`${base}/export`} className={buttonVariants({ variant: "secondary", size: "sm" })} download>
              {t("export")}
            </a>
          )}
        </div>
        {(total > 0 || filtered) && (
          <LiveFilterForm className="grid grid-cols-2 items-end gap-2 sm:flex sm:flex-wrap" aria-label={t("filters")}>
            <div className="grid gap-1.5">
              <Label htmlFor="people-q">{t("search")}</Label>
              <Input id="people-q" name="q" type="search" defaultValue={filter.q ?? ""} maxLength={200} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="people-status">{t("status")}</Label>
              <NativeSelect id="people-status" name="status" defaultValue={filter.status ?? ""}>
                <option value="">{t("all")}</option>
                {SUBSCRIBER_FILTERS.map((s) => (
                  <option key={s} value={s}>
                    {t(`statuses.${s}`)}
                  </option>
                ))}
              </NativeSelect>
            </div>
            {filtered && (
              <Link href={base} className="pb-2 text-sm text-text-secondary underline decoration-1 underline-offset-2 hover:text-foreground">
                {t("clear")}
              </Link>
            )}
          </LiveFilterForm>
        )}
        <div className="grid gap-3 transition-opacity duration-150 group-has-[[data-pending]]/live:opacity-60">
          <p aria-live="polite" className="text-sm text-text-secondary tabular-nums">
            {total === 0 ? t(filtered ? "emptyFiltered" : "empty") : t("count", { count: total })}
          </p>
          {rows.length > 0 && (
            <SteadyList>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("person")}</TableHead>
                    <TableHead>{t("status")}</TableHead>
                    <TableHead className="hidden @xl:table-cell">{t("consent")}</TableHead>
                    <TableHead>
                      <span className="sr-only">{t("actions")}</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((row) => {
                    const status = row.status === "unsubscribed" ? "unsubscribed" : row.gets ? "active" : "stopped";
                    const name = [row.firstName, row.lastName].filter(Boolean).join(" ");
                    return (
                      <TableRow key={row.contactId} className="align-top">
                        <TableCell className="text-sm">
                          <Link href={`/contacts/${row.contactId}`} className="block max-w-60 truncate underline-offset-2 hover:underline">
                            {row.email}
                          </Link>
                          {name && <div className="max-w-60 truncate text-xs text-text-secondary">{name}</div>}
                        </TableCell>
                        <TableCell className="text-sm">
                          <span className="inline-flex items-center gap-1.5">
                            <span aria-hidden className={`size-1.5 shrink-0 ${DOT[status]}`} />
                            {t(`statuses.${status}`)}
                          </span>
                          {row.unsubscribedAt && <div className="text-xs text-text-secondary">{day(row.unsubscribedAt)}</div>}
                        </TableCell>
                        <TableCell className="hidden text-sm @xl:table-cell">
                          <div>
                            {t(`sources.${row.source}`, { name: row.originName ?? row.addedBy ?? "—" })}, {day(row.consentAt)}
                          </div>
                          <div className="line-clamp-2 max-w-80 text-xs text-text-secondary [overflow-wrap:anywhere]" title={row.consentText}>
                            {row.consentText}
                          </div>
                        </TableCell>
                        <TableCell className="text-right">{row.status === "active" && <RemoveSubscriber listId={id} contactId={row.contactId} email={row.email} />}</TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </SteadyList>
          )}
          {pages > 1 && (
            <nav aria-label={t("pages")} className="flex items-center justify-between gap-3 text-sm">
              {filter.page > 1 ? <Link href={href(filter.page - 1)}>{t("previous")}</Link> : <span />}
              <span className="text-text-secondary tabular-nums">{t("page", { page: filter.page, pages })}</span>
              {filter.page < pages ? <Link href={href(filter.page + 1)}>{t("next")}</Link> : <span />}
            </nav>
          )}
        </div>
      </section>

      <AddPeople listId={id} today={new Date().toISOString().slice(0, 10)} />
      <ListForm
        id={id}
        initial={{ name: list.name, formEnabled: list.formEnabled, formTitle: list.formTitle ?? "", formText: list.formText ?? "", consentText: list.consentText ?? "" }}
        brandId={list.brand.id}
        address={new URL(`/s/${id}`, process.env.BETTER_AUTH_URL).href}
        locale={list.brand.locale}
      />
    </div>
  );
}
