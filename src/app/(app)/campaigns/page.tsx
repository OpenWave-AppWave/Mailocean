import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { listCampaigns, listProducts } from "@/lib/campaigns";
import { requireMember } from "@/lib/session";
import { NewCampaignForm } from "./new-campaign-form";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("campaigns"))("title") };
}

export default async function CampaignsPage() {
  await requireMember();
  const [campaigns, products, t] = await Promise.all([listCampaigns(), listProducts(), getTranslations("campaigns")]);
  return (
    <div className="grid max-w-5xl gap-4">
      <NewCampaignForm products={products.map((p) => ({ id: p.id, name: p.name }))} />
      <section aria-labelledby="campaigns-list" className="glass-dense grid gap-3 rounded-lg p-5">
        <h2 id="campaigns-list" className="text-base font-semibold">
          {t("list")}
        </h2>
        {campaigns.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("empty")}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("columns.name")}</TableHead>
                <TableHead>{t("columns.product")}</TableHead>
                <TableHead>{t("columns.status")}</TableHead>
                <TableHead className="text-right">{t("columns.audience")}</TableHead>
                <TableHead className="text-right">{t("columns.mailboxes")}</TableHead>
                <TableHead className="text-right">{t("columns.steps")}</TableHead>
                <TableHead>{t("columns.readiness")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {campaigns.map((c) => (
                <TableRow key={c.id}>
                  <TableCell className="max-w-64">
                    <Link href={`/campaigns/${c.id}`} className="block truncate font-medium underline-offset-2 hover:underline">
                      {c.name}
                    </Link>
                    <div className="truncate text-xs text-muted-foreground">{c.createdBy}</div>
                  </TableCell>
                  <TableCell className="max-w-48 truncate text-sm">{c.product ?? "—"}</TableCell>
                  <TableCell>
                    <Badge variant="secondary">{t(`status.${c.status}`)}</Badge>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{c.readiness?.audience ?? 0}</TableCell>
                  <TableCell className="text-right tabular-nums">{c.mailboxes}</TableCell>
                  <TableCell className="text-right tabular-nums">{c.steps}</TableCell>
                  <TableCell className={c.readiness?.ready ? "text-sm text-success" : "text-sm text-text-secondary"}>
                    {c.readiness?.ready ? t("ready") : t("notReady")}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>
    </div>
  );
}
