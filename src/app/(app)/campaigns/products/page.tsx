import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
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
    <section aria-labelledby="products-title" className="glass-dense grid max-w-4xl gap-4 rounded-lg p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="products-title" className="text-base font-semibold">
          {t("title")}
        </h2>
        <Link href="/campaigns/products/new" className={buttonVariants()}>
          {t("add")}
        </Link>
      </div>
      <p className="text-sm text-text-secondary">{t("help")}</p>
      {products.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("empty")}</p>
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
                <TableCell className="max-w-56">
                  <Link href={`/campaigns/products/${p.id}`} className="block truncate font-medium underline-offset-2 hover:underline">
                    {p.name}
                  </Link>
                </TableCell>
                <TableCell className="hidden max-w-96 truncate text-sm text-text-secondary @lg:table-cell">{p.description}</TableCell>
                <TableCell className="text-right tabular-nums">{p.campaigns}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </section>
  );
}
