import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { LiveFilterForm } from "@/components/live-filter-form";
import { NativeSelect } from "@/components/native-select";
import { PageHeader } from "@/components/page-header";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { OUTGOING_STATUSES } from "@/db/schema";
import { withoutQueryValues } from "@/lib/db";
import { brandNames } from "@/lib/mailing/brands";
import { type LogFilter, mailLog } from "@/lib/mailing/queue";
import { requireMember } from "@/lib/session";
import { AllowAgain, EraseAddress } from "./erase-address";

// A dot next to the text, so colour never carries the meaning alone.
const DOT = { queued: "bg-muted-foreground", sending: "bg-muted-foreground", sent: "bg-success", failed: "bg-destructive", skipped: "bg-muted-foreground" } as const;

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("marketing.log"))("title") };
}

function href(filter: LogFilter) {
  const query = new URLSearchParams({ ...(filter.brandId && { brand: filter.brandId }), ...(filter.status && { status: filter.status }), ...(filter.page > 1 && { page: String(filter.page) }) });
  return query.size ? `/marketing/log?${query}` : "/marketing/log";
}

/** Every transactional message of the last 90 days: when, which template, to whom (masked) and how it went. Never its text. */
export default async function MailLogPage({ searchParams }: PageProps<"/marketing/log">) {
  await requireMember();
  const query = await searchParams;
  const [brands, t, th, format] = await Promise.all([brandNames(), getTranslations("marketing.log"), getTranslations("pageHeader"), getFormatter()]);
  const filter: LogFilter = {
    brandId: brands.find((b) => b.id === query.brand)?.id,
    status: OUTGOING_STATUSES.find((s) => s === query.status),
    page: Math.min(100_000, Math.max(1, Math.trunc(Number(query.page)) || 1)),
  };
  const { rows, total, pages } = await withoutQueryValues(mailLog(filter));
  const filtered = Boolean(filter.brandId || filter.status);
  return (
    <div className="group/live grid max-w-work min-w-0 gap-6">
      <PageHeader title={t("title")} description={th("mailLog")} />
      <LiveFilterForm className="grid grid-cols-2 items-end gap-2 sm:flex sm:flex-wrap" aria-label={t("filters")}>
        <div className="grid gap-1.5">
          <Label htmlFor="log-brand">{t("brand")}</Label>
          <NativeSelect id="log-brand" name="brand" defaultValue={filter.brandId ?? ""} className="w-full sm:w-auto sm:max-w-48">
            <option value="">{t("all")}</option>
            {brands.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="log-status">{t("status")}</Label>
          <NativeSelect id="log-status" name="status" defaultValue={filter.status ?? ""} className="w-full sm:w-auto sm:max-w-48">
            <option value="">{t("all")}</option>
            {OUTGOING_STATUSES.map((s) => (
              <option key={s} value={s}>
                {t(`statuses.${s}`)}
              </option>
            ))}
          </NativeSelect>
        </div>
        {filtered && (
          <Link href="/marketing/log" className="pb-2 text-sm text-text-secondary underline decoration-1 underline-offset-2 hover:text-foreground">
            {t("clear")}
          </Link>
        )}
      </LiveFilterForm>

      <section aria-labelledby="log-count" className="@container grid min-w-0 gap-3 transition-opacity duration-150 group-has-[[data-pending]]/live:opacity-60">
        <h2 id="log-count" aria-live="polite" className="text-sm font-medium text-text-secondary tabular-nums">
          {t("count", { count: total })}
        </h2>
        {rows.length === 0 ? (
          <p className="max-w-prose text-sm">{t(filtered ? "emptyFiltered" : "empty")}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("time")}</TableHead>
                <TableHead>{t("template")}</TableHead>
                <TableHead className="hidden @2xl:table-cell">{t("brand")}</TableHead>
                <TableHead className="hidden @md:table-cell">{t("to")}</TableHead>
                <TableHead>{t("status")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.id} className="align-top">
                  <TableCell className="text-sm whitespace-nowrap tabular-nums">
                    <time dateTime={row.createdAt.toISOString()}>{format.dateTime(row.createdAt, { dateStyle: "short", timeStyle: "short" })}</time>
                  </TableCell>
                  <TableCell className="text-sm">
                    <div className="max-w-60 truncate">
                      {row.kind === "confirmation" ? (
                        t("confirmation")
                      ) : row.templateId ? (
                        <Link href={`/marketing/templates/${row.templateId}`} className="underline-offset-2 hover:underline">
                          {row.template}
                        </Link>
                      ) : (
                        t("templateGone")
                      )}
                    </div>
                    <div className="max-w-60 truncate text-text-secondary @md:hidden">{row.to ?? t("erased")}</div>
                  </TableCell>
                  <TableCell className="hidden text-sm @2xl:table-cell">
                    <div className="max-w-40 truncate">{row.brand}</div>
                  </TableCell>
                  <TableCell className="hidden text-sm text-text-secondary @md:table-cell">
                    <div className="max-w-60 truncate">{row.to ?? t("erased")}</div>
                  </TableCell>
                  <TableCell className="text-sm">
                    <span className="inline-flex items-center gap-1.5">
                      <span aria-hidden className={`size-1.5 shrink-0 ${DOT[row.status]}`} />
                      {t(`statuses.${row.status}`)}
                    </span>
                    {row.error && <p className="text-xs text-text-secondary">{t(row.status === "queued" ? "retrying" : `reasons.${row.error}`)}</p>}
                    {row.status === "sent" && row.bounce && <p className="text-xs text-warning">{t(`bounces.${row.bounce}`)}</p>}
                    {row.complainedAt && <p className="text-xs text-warning">{t("complained")}</p>}
                    {row.bounce === "hard" && row.to && <AllowAgain id={row.id} address={row.to} />}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        {pages > 1 && (
          <nav aria-label={t("pages")} className="flex items-center justify-between gap-3 text-sm">
            {filter.page > 1 ? <Link href={href({ ...filter, page: filter.page - 1 })}>{t("previous")}</Link> : <span />}
            <span className="text-text-secondary tabular-nums">{t("page", { page: filter.page, pages })}</span>
            {filter.page < pages ? <Link href={href({ ...filter, page: filter.page + 1 })}>{t("next")}</Link> : <span />}
          </nav>
        )}
      </section>
      <EraseAddress />
    </div>
  );
}
