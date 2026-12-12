"use client";

import { cn } from "cn";
import { useFormatter, useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type DragEvent, useOptimistic, useState, useTransition } from "react";
import { LEAD_STATUSES } from "@/db/schema";
import { setStageAction } from "./actions";
import { LeadStageSelect } from "./lead-stage-select";
import { BlobAvatar } from "@/components/blob-avatar";

export type BoardLead = {
  id: string;
  email: string;
  name: string;
  company: string | null;
  stage: (typeof LEAD_STATUSES)[number];
  value: number | null;
  owner: string | null;
  nextDue: string | null;
};

/**
 * The pipeline: one column per stage. Cards move by drag and drop, or with each card's stage select (the
 * keyboard and screen-reader path).
 */
export function Board({ leads, today, totals }: { leads: BoardLead[]; today: string; totals: Record<string, { count: number; value: number }> }) {
  const t = useTranslations("crm");
  const format = useFormatter();
  const router = useRouter();
  // The move shows at once; once the server answers, the refreshed `leads` take over (or undo a refused move).
  const [items, moveOptimistic] = useOptimistic(leads, (state, moved: { id: string; stage: BoardLead["stage"] | null }) =>
    // Out of the pipeline (null): the card leaves the board.
    state.flatMap((l) => (l.id !== moved.id ? [l] : moved.stage ? [{ ...l, stage: moved.stage }] : [])),
  );
  const [over, setOver] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  const money = (value: number) => format.number(value, { style: "currency", currency: "PLN", maximumFractionDigits: 0 });
  function move(id: string, stage: BoardLead["stage"] | null) {
    startTransition(async () => {
      setFailure(null);
      moveOptimistic({ id, stage });
      const result = await setStageAction(id, stage ?? "");
      if (!result.ok) setFailure(t("moveFailed"));
      router.refresh();
    });
  }
  const drop = (stage: BoardLead["stage"]) => (e: DragEvent) => {
    e.preventDefault();
    setOver(null);
    // Only cards from this board: dropped text that happens to be some contact's id moves nothing.
    const lead = items.find((l) => l.id === e.dataTransfer.getData("text/plain"));
    if (lead && lead.stage !== stage) move(lead.id, stage);
  };

  return (
    <>
      <p role="status" className="text-sm text-destructive empty:hidden">
        {failure}
      </p>
      <div className="-mx-4 flex snap-x items-start gap-3 overflow-x-auto px-4 pb-2 md:mx-0 md:px-0">
        {LEAD_STATUSES.map((stage) => {
          const inStage = items.filter((l) => l.stage === stage);
          // Counts and value come from the whole pipeline, not only the cards on the board, adjusted for moves in flight.
          const before = leads.filter((l) => l.stage === stage);
          const sum = (list: BoardLead[]) => list.reduce((acc, l) => acc + (l.value ?? 0), 0);
          const count = (totals[stage]?.count ?? before.length) + inStage.length - before.length;
          const total = (totals[stage]?.value ?? 0) + sum(inStage) - sum(before);
          return (
            <section
              key={stage}
              aria-labelledby={`stage-${stage}`}
              onDragOver={(e) => {
                e.preventDefault();
                setOver(stage);
              }}
              onDragLeave={() => setOver((current) => (current === stage ? null : current))}
              onDrop={drop(stage)}
              className={cn(
                "glass-dense grid w-72 shrink-0 snap-start content-start gap-3 rounded-lg p-3 transition-colors duration-[120ms]",
                over === stage && "border-brand-ink",
              )}
            >
              <header className="flex items-baseline justify-between gap-2 px-1">
                <h2 id={`stage-${stage}`} className="text-sm font-semibold">
                  {t(`stages.${stage}`)} <span className="font-normal text-muted-foreground tabular-nums">{count}</span>
                </h2>
                {total > 0 && <span className="text-xs text-text-secondary tabular-nums">{money(total)}</span>}
              </header>
              {/* Long columns scroll on their own, so every stage stays in view. */}
              <ol className="-mr-1 grid max-h-[calc(100dvh-17rem)] gap-2 overflow-y-auto pr-1">
                {inStage.map((lead) => {
                  const overdue = lead.nextDue !== null && lead.nextDue < today;
                  return (
                    <li
                      key={lead.id}
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.setData("text/plain", lead.id);
                        e.dataTransfer.effectAllowed = "move";
                      }}
                      className="grid animate-enter cursor-grab gap-2 rounded-md border border-border bg-muted p-3 transition-[background-color,border-color] duration-[120ms] hover:border-input active:cursor-grabbing"
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <BlobAvatar seed={lead.id} label={lead.name} size={30} />
                        <div className="grid min-w-0 gap-0.5">
                          <Link href={`/contacts/${lead.id}`} className="truncate text-sm font-medium hover:underline">
                            {lead.name}
                          </Link>
                          {lead.company && <span className="truncate text-xs text-text-secondary">{lead.company}</span>}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-text-secondary">
                        {lead.value !== null && <span className="font-medium text-foreground tabular-nums">{money(lead.value)}</span>}
                        {lead.owner && <span>{lead.owner}</span>}
                        {lead.nextDue && (
                          <span className={cn("tabular-nums", overdue && "font-medium text-destructive")}>
                            {t(overdue ? "card.overdue" : "card.due", { date: format.dateTime(new Date(`${lead.nextDue}T12:00:00Z`), { day: "numeric", month: "short" }) })}
                          </span>
                        )}
                      </div>
                      <LeadStageSelect
                        contactId={lead.id}
                        stage={lead.stage}
                        label={t("card.stageFor", { name: lead.name })}
                        onMove={(next) => move(lead.id, next)}
                        className="h-7 justify-self-start border-transparent bg-transparent px-2 text-xs text-text-secondary shadow-none hover:border-input focus-visible:border-ring"
                      />
                    </li>
                  );
                })}
              </ol>
              {inStage.length === 0 && <p className="px-1 text-xs text-muted-foreground">{t("emptyStage")}</p>}
            </section>
          );
        })}
      </div>
    </>
  );
}
