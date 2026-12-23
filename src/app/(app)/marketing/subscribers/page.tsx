import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { brandNames } from "@/lib/mailing/brands";
import { mailingLists } from "@/lib/mailing/subscribers";
import { requireMember } from "@/lib/session";
import { NewList } from "./new-list";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("marketing.subscribers"))("title") };
}

export default async function SubscribersPage() {
  await requireMember();
  const [lists, brands, t, th, format] = await Promise.all([mailingLists(), brandNames(), getTranslations("marketing.subscribers"), getTranslations("pageHeader"), getFormatter()]);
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
        </>
      )}
    </div>
  );
}
