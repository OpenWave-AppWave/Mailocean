import { cn } from "cn";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { EmptyState } from "@/components/empty-state";
import { MorphName } from "@/components/morph-name";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { listCampaigns, listProducts } from "@/lib/campaigns";
import { requireMember } from "@/lib/session";
import { NewCampaignForm } from "./new-campaign-form";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("campaigns"))("title") };
}

export default async function CampaignsPage() {
  await requireMember();
  const [campaigns, products, t, te] = await Promise.all([listCampaigns(), listProducts(), getTranslations("campaigns"), getTranslations("emptyStates")]);
  return (
    <div className="grid max-w-5xl gap-4">
      <NewCampaignForm products={products.map((p) => ({ id: p.id, name: p.name }))} />
      <section aria-labelledby="campaigns-list" className="glass-dense grid gap-3 rounded-lg p-5">
        <h2 id="campaigns-list" className="text-base font-semibold">
          {t("list")}
        </h2>
        {campaigns.length === 0 ? (
          <EmptyState
            compact
            headingLevel={3}
            title={t("empty")}
            description={te("campaignsBody")}
            action={
              // The form above is the way to create one; this jumps to its first field.
              <a href="#campaign-name" className={buttonVariants({ variant: "secondary", size: "sm" })}>
                {te("campaignsAction")}
              </a>
            }
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("columns.name")}</TableHead>
                <TableHead className="hidden @4xl:table-cell">{t("columns.product")}</TableHead>
                <TableHead>{t("columns.status")}</TableHead>
                <TableHead className="hidden text-right @xl:table-cell">{t("columns.audience")}</TableHead>
                <TableHead className="hidden text-right @3xl:table-cell">{t("columns.mailboxes")}</TableHead>
                <TableHead className="hidden text-right @3xl:table-cell">{t("columns.steps")}</TableHead>
                <TableHead className="hidden @lg:table-cell">{t("columns.readiness")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {campaigns.map((c) => (
                <TableRow key={c.id}>
                  <TableCell>
                    <div className="max-w-[min(14.5rem,100cqw_-_10.5rem)]">
                      <Link href={`/campaigns/${c.id}`} className="block truncate font-medium underline-offset-2 hover:underline">
                        <MorphName name={`campaign-${c.id}`}>{c.name}</MorphName>
                      </Link>
                      <div className="truncate text-xs text-muted-foreground">{c.createdBy}</div>
                    </div>
                  </TableCell>
                  <TableCell className="hidden text-sm @4xl:table-cell">
                    <div className="max-w-42 truncate">{c.product ?? "—"}</div>
                  </TableCell>
                  <TableCell>
                    <Badge variant={c.status === "active" ? "success" : c.status === "paused" ? "warning" : "neutral"}>{t(`status.${c.status}`)}</Badge>
                  </TableCell>
                  <TableCell className="hidden text-right tabular-nums @xl:table-cell">{c.audience}</TableCell>
                  <TableCell className="hidden text-right tabular-nums @3xl:table-cell">{c.mailboxes}</TableCell>
                  <TableCell className="hidden text-right tabular-nums @3xl:table-cell">{c.steps}</TableCell>
                  <TableCell className={cn("hidden text-sm @lg:table-cell", c.ready ? "text-success" : "text-text-secondary")}>
                    {c.ready === null ? "—" : c.ready ? t("ready") : t("notReady")}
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
