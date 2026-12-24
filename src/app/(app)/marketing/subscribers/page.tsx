import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { brandNames } from "@/lib/mailing/brands";
import { listSegments } from "@/lib/mailing/segments";
import { mailingLists } from "@/lib/mailing/subscribers";
import { requireMember } from "@/lib/session";
import { NewList } from "./new-list";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("marketing.subscribers"))("title") };
}

export default async function SubscribersPage() {
  await requireMember();
  const [lists, segments, brands, t, ts, th, format] = await Promise.all([mailingLists(), listSegments(), brandNames(), getTranslations("marketing.subscribers"), getTranslations("marketing.segments"), getTranslations("pageHeader"), getFormatter()]);
  return (
    <div className="grid max-w-work gap-8">
      <PageHeader title={t("title")} description={th("subscribers")} />
      {brands.length === 0 ? (
        <EmptyState
          title={t("noBrand")}
          description={t("noBrandHelp")}
          action={
            <Link href="/marketing/brands/new" className={buttonVariants()}>
              {t("addBrand")}
            </Link>
          }
        />
      ) : (
        <>
          {lists.length > 0 && (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("list")}</TableHead>
                  <TableHead className="hidden @md:table-cell">{t("brand")}</TableHead>
                  <TableHead className="text-right">{t("active")}</TableHead>
                  <TableHead className="hidden @lg:table-cell">{t("form")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {lists.map((list) => (
                  <TableRow key={list.id}>
                    <TableCell>
                      <Link href={`/marketing/subscribers/${list.id}`} className="block max-w-60 truncate font-medium underline-offset-2 hover:underline">
                        {list.name}
                      </Link>
                    </TableCell>
                    <TableCell className="hidden text-sm @md:table-cell">
                      <div className="max-w-40 truncate">{list.brand}</div>
                    </TableCell>
                    <TableCell className="text-right text-sm tabular-nums">{format.number(list.active)}</TableCell>
                    <TableCell className="hidden @lg:table-cell">
                      <Badge variant={list.formEnabled ? "success" : "neutral"}>{t(list.formEnabled ? "formOn" : "formOff")}</Badge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          <NewList brands={brands} first={lists.length === 0} />
          {lists.length > 0 && (
            <section aria-labelledby="segments-title" className="grid gap-3">
              <div className="grid gap-1">
                <h2 id="segments-title" className="text-base font-medium">
                  {ts("title")}
                </h2>
                <p className="max-w-prose text-sm text-text-secondary">{ts("help")}</p>
              </div>
              {segments.length > 0 && (
                <ul className="surface-panel divide-y divide-border">
                  {segments.map((segment) => (
                    <li key={segment.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 py-2.5 text-sm">
                      <Link href={`/marketing/subscribers/segments/${segment.id}`} className="font-medium underline-offset-2 [overflow-wrap:anywhere] hover:underline">
                        {segment.name}
                      </Link>
                      <span className="text-text-secondary">{segment.brand}</span>
                    </li>
                  ))}
                </ul>
              )}
              <div className="flex flex-wrap gap-2">
                {brands
                  .filter((brand) => lists.some((list) => list.brandId === brand.id))
                  .map((brand) => (
                    <Link key={brand.id} href={`/marketing/subscribers/segments/new?brand=${brand.id}`} className={buttonVariants({ variant: "secondary" })}>
                      {ts("newOf", { brand: brand.name })}
                    </Link>
                  ))}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
