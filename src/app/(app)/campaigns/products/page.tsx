import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { EmptyState } from "@/components/empty-state";
import { buttonVariants } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { listProducts } from "@/lib/campaigns";
import { requireMember } from "@/lib/session";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("campaigns.tabs"))("products") };
}

export default async function ProductsPage() {
  await requireMember();
  const [products, t] = await Promise.all([listProducts(), getTranslations("campaigns.products")]);
  return (
    <section aria-labelledby="products-title" className="grid max-w-work gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="products-title" className="text-base font-medium">
          {t("title")}
        </h2>
        <Link href="/campaigns/products/new" className={buttonVariants()}>
          {t("add")}
        </Link>
      </div>
      <p className="text-sm text-text-secondary">{t("help")}</p>
      {products.length === 0 ? (
        <EmptyState title={t("empty")} headingLevel={3} />
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("name")}</TableHead>
              <TableHead className="hidden @lg:table-cell">{t("description")}</TableHead>
              <TableHead className="text-right">{t("campaigns")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {products.map((p) => (
              <TableRow key={p.id}>
                <TableCell>
                  <Link href={`/campaigns/products/${p.id}`} className="block max-w-50 truncate font-medium underline-offset-2 hover:underline">
                    {p.name}
                  </Link>
                </TableCell>
                <TableCell className="hidden text-sm text-text-secondary @lg:table-cell">
                  <div className="max-w-90 truncate">{p.description}</div>
                </TableCell>
                <TableCell className="text-right tabular-nums">{p.campaigns}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </section>
  );
}
