import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { EmptyState } from "@/components/empty-state";
import { SegmentedControl } from "@/components/segmented-control";
import { buttonVariants } from "@/components/ui/button";
import { handoverStates, MAX_LEADS } from "@/lib/connect/handover";
import { BOARD_LIMIT, leadBoard, stageTotals, todayIn } from "@/lib/crm";
import { withoutQueryValues } from "@/lib/db";
import { requireMember } from "@/lib/session";
import { Board } from "./board";
import { HandoverMany } from "./handover";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("crm"))("tabs.board") };
}

export default async function CrmBoardPage({ searchParams }: PageProps<"/crm">) {
  const [{ user }, query, t, te, format] = await Promise.all([requireMember(), searchParams, getTranslations("crm"), getTranslations("emptyStates"), getFormatter()]);
  const mine = query.owner === "me";
  const [leads, totals] = await Promise.all([withoutQueryValues(leadBoard(mine ? user.id : undefined)), stageTotals(mine ? user.id : undefined)]);
  // Leads that are not in Hydrophone yet, while it is connected.
  const handovers = await handoverStates(leads.map((l) => l.id));
  const unsent = leads.filter((l) => handovers?.get(l.id)?.state === "none");
  const all = totals.reduce((sum, s) => sum + s.count, 0);
  const open = totals.filter((s) => s.stage !== "won" && s.stage !== "lost");
  const pipeline = open.reduce((sum, s) => sum + s.value, 0);
  const won = totals.find((s) => s.stage === "won")?.value ?? 0;
  const money = (value: number) => format.number(value, { style: "currency", currency: "PLN", maximumFractionDigits: 0 });
  return (
    <div className="grid gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl
          label={t("filter")}
          value={mine ? "me" : "all"}
          items={[
            { value: "all", href: "/crm", label: t("everyone") },
            { value: "me", href: "/crm?owner=me", label: t("mine") },
          ]}
        />
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <p className="text-sm text-text-secondary">
            {t("summary", { open: open.reduce((sum, s) => sum + s.count, 0), pipeline: money(pipeline), won: money(won) })}
          </p>
          {unsent.length > 0 && (
            <HandoverMany max={MAX_LEADS} leads={unsent.map((l) => ({ id: l.id, name: [l.firstName, l.lastName].filter(Boolean).join(" ") || l.email, company: l.company }))} />
          )}
          <Link href={mine ? "/contacts?stage=any&owner=me" : "/contacts?stage=any"} className="text-sm font-medium underline-offset-2 hover:underline">
            {t("asList")}
          </Link>
        </div>
      </div>
      {all > BOARD_LIMIT && <p className="text-sm text-warning">{t("limited", { shown: BOARD_LIMIT, total: all })}</p>}
      {leads.length === 0 ? (
        <EmptyState
          title={te("crmTitle")}
          description={te("crmBody")}
          action={
            <Link href="/inbox" className={buttonVariants()}>
              {te("crmAction")}
            </Link>
          }
        />
      ) : (
        <Board
          today={todayIn()}
          totals={Object.fromEntries(totals.map((s) => [s.stage, { count: s.count, value: s.value }]))}
          leads={leads.map((l) => ({
            id: l.id,
            email: l.email,
            name: [l.firstName, l.lastName].filter(Boolean).join(" ") || l.email,
            company: l.company,
            stage: l.stage ?? "new",
            value: l.value,
            owner: l.owner,
            nextDue: l.nextDue,
            leadAt: l.leadAt?.toISOString() ?? null,
            managed: handovers?.get(l.id)?.managed ?? false,
          }))}
        />
      )}
    </div>
  );
}
