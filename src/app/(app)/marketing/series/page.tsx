import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { brandNames } from "@/lib/mailing/brands";
import { listSeries } from "@/lib/mailing/series";
import { mailingLists } from "@/lib/mailing/subscribers";
import { requireMember } from "@/lib/session";
import { NewSeries } from "./new-series";
import { SERIES_TONES } from "./tones";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("marketing.series"))("title") };
}

export default async function SeriesListPage() {
  await requireMember();
  const [rows, brands, lists, t, th, format] = await Promise.all([listSeries(), brandNames(), mailingLists(), getTranslations("marketing.series"), getTranslations("pageHeader"), getFormatter()]);
  return (
    <div className="grid max-w-work gap-8">
      <PageHeader title={t("title")} description={th("series")} />
      {rows.length > 0 && (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("name")}</TableHead>
              <TableHead className="hidden @lg:table-cell">{t("brand")}</TableHead>
              <TableHead className="hidden @md:table-cell">{t("startsWhen")}</TableHead>
              <TableHead>{t("status")}</TableHead>
              <TableHead className="hidden text-right @sm:table-cell">{t("inside")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.id}>
                <TableCell>
                  <Link href={`/marketing/series/${row.id}`} className="block max-w-60 truncate font-medium underline-offset-2 hover:underline">
                    {row.name}
                  </Link>
                </TableCell>
                <TableCell className="hidden text-sm @lg:table-cell">
                  <div className="max-w-40 truncate">{row.brand}</div>
                </TableCell>
                <TableCell className="hidden text-sm @md:table-cell">
                  <div className="max-w-56 truncate">{row.trigger === "event" ? t("onEvent", { event: row.event ?? "" }) : t("onList", { list: row.list ?? "" })}</div>
                </TableCell>
                <TableCell>
                  <Badge variant={SERIES_TONES[row.status]}>{t(`statuses.${row.status}`)}</Badge>
                </TableCell>
                <TableCell className="hidden text-right text-sm tabular-nums @sm:table-cell">{format.number(row.people)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {brands.length > 0 ? (
        <NewSeries brands={brands} lists={lists.map((list) => ({ value: list.id, label: list.name, brandId: list.brandId }))} />
      ) : (
        <EmptyState
          title={t("noBrand")}
          description={t("noBrandHelp")}
          action={
            <Link href="/marketing/brands/new" className={buttonVariants()}>
              {t("addBrand")}
            </Link>
          }
        />
      )}
    </div>
  );
}
