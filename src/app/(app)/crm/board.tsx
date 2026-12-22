"use client";

import { cn } from "cn";
import { GripVertical } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type DragEvent, type PointerEvent, useOptimistic, useRef, useState, useTransition } from "react";
import { createPortal } from "react-dom";
import { LEAD_STATUSES } from "@/db/schema";
import { setStageAction } from "./actions";
import { LeadStageSelect } from "./lead-stage-select";
import { BlobAvatar } from "@/components/blob-avatar";
import { STAGE_VARIANT } from "@/components/lead-stage";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/components/toast";

type Stage = (typeof LEAD_STATUSES)[number];

/** The stage column at a screen point (touch drags have no drop events); short columns count down to the bottom. */
function stageAt(x: number, y: number): Stage | undefined {
  const column = [...document.querySelectorAll<HTMLElement>("[data-stage]")].find((el) => {
    const box = el.getBoundingClientRect();
    return x >= box.left && x <= box.right && y >= box.top;
  });
  return LEAD_STATUSES.find((s) => s === column?.dataset.stage);
}

export type BoardLead = {
  id: string;
  email: string;
  name: string;
  company: string | null;
  stage: Stage;
  value: number | null;
  owner: string | null;
  nextDue: string | null;
  /** When the lead entered the pipeline (ISO): an Undo of a removal restores it. */
  leadAt: string | null;
  /** In Hydrophone, which decides the stage: the card does not move. */
  managed: boolean;
};

/**
 * The pipeline: one column per stage. Cards move by drag and drop (HTML5 with a mouse, the grip with touch or pen),
 * or with each card's stage select (the keyboard and screen-reader path). Every move shows at once, rolls back when
 * the server refuses it and offers Undo.
 */
export function Board({ leads, today, totals }: { leads: BoardLead[]; today: string; totals: Record<string, { count: number; value: number }> }) {
  const t = useTranslations("crm");
  const format = useFormatter();
  const router = useRouter();
  // The move shows at once; once the server answers, the refreshed `leads` take over (or undo a refused move).
  const [items, moveOptimistic] = useOptimistic(leads, (state, moved: { id: string; stage: Stage | null }) =>
    // Out of the pipeline (null): the card leaves the board.
    state.flatMap((l) => (l.id !== moved.id ? [l] : moved.stage ? [{ ...l, stage: moved.stage }] : [])),
  );
  const toast = useToast();
  const [over, setOver] = useState<Stage | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  // Touch drag: the finger's position for the floating label; the ref blocks a parallel HTML5 drag.
  const [ghost, setGhost] = useState<{ name: string; x: number; y: number } | null>(null);
  const touchDrag = useRef<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const lastStep = useRef(0);
  const [, startTransition] = useTransition();

  const money = (value: number) => format.number(value, { style: "currency", currency: "PLN", maximumFractionDigits: 0 });
  type Moving = Pick<BoardLead, "id" | "name" | "stage" | "leadAt">;
  /** `undoOf`: this move reverts one to `undoOf` (the stage the lead should still be in); the server refuses otherwise. */
  function move(lead: Moving, stage: Stage | null, undoOf?: Stage | null) {
    const undo = undoOf !== undefined;
    startTransition(async () => {
      moveOptimistic({ id: lead.id, stage });
      const result = await setStageAction(lead.id, stage ?? "", undo ? { stage: undoOf ?? "", leadAt: lead.leadAt } : undefined);
      if (!result.ok) toast({ variant: "error", title: t(result.error === "changed" ? "changedMeanwhile" : result.error === "managed_elsewhere" ? "errors.managed_elsewhere" : "moveFailed") });
      else
        toast({
          title: stage ? t("moved", { name: lead.name, stage: t(`stages.${stage}`) }) : t("removed", { name: lead.name }),
          // The lead is expected in `stage` now; going back restores its original pipeline start too.
          undo: undo ? undefined : () => move(lead, lead.stage, stage),
        });
      router.refresh();
    });
  }
  const dropOn = (stage: Stage, id: string) => {
    // Only cards from this board: dropped text that happens to be some contact's id moves nothing.
    const lead = items.find((l) => l.id === id);
    if (lead && lead.stage !== stage) move(lead, stage);
  };
  const endDrag = () => {
    touchDrag.current = null;
    setDragging(null);
    setGhost(null);
    setOver(null);
  };
  const drop = (stage: Stage) => (e: DragEvent) => {
    e.preventDefault();
    // The moved card remounts in its new column, so its own dragend never reaches React: reset here.
    endDrag();
    dropOn(stage, e.dataTransfer.getData("text/plain"));
  };
  const grip = (lead: BoardLead) => ({
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      // A mouse drags the whole card with HTML5 drag and drop.
      if (e.pointerType === "mouse") return;
      e.currentTarget.setPointerCapture(e.pointerId);
      touchDrag.current = lead.id;
      setDragging(lead.id);
      setGhost({ name: lead.name, x: e.clientX, y: e.clientY });
    },
    onPointerMove: (e: PointerEvent<HTMLElement>) => {
      if (touchDrag.current !== lead.id) return;
      setGhost({ name: lead.name, x: e.clientX, y: e.clientY });
      setOver(stageAt(e.clientX, e.clientY) ?? null);
      // Near an edge the board steps one column (it snaps per column), at most every 500 ms.
      // shortcut: steps only while the finger moves; a timer-driven scroll if members ask for it.
      const box = scroller.current?.getBoundingClientRect();
      const edge = box && (e.clientX < box.left + 48 ? -1 : e.clientX > box.right - 48 ? 1 : 0);
      if (edge && e.timeStamp - lastStep.current > 500) {
        lastStep.current = e.timeStamp;
        scroller.current?.scrollBy({ left: edge * 300, behavior: "smooth" });
      }
    },
    onPointerUp: (e: PointerEvent<HTMLElement>) => {
      if (touchDrag.current !== lead.id) return;
      const stage = stageAt(e.clientX, e.clientY);
      endDrag();
      if (stage) dropOn(stage, lead.id);
    },
    onPointerCancel: endDrag,
  });

  return (
    <>
      <div ref={scroller} className="-mx-4 flex snap-x items-start gap-3 overflow-x-auto px-4 pb-2 md:mx-0 md:px-0">
        {LEAD_STATUSES.map((stage) => {
          const inStage = items.filter((l) => l.stage === stage);
          // Counts and value come from the whole pipeline, not only the cards on the board, adjusted for moves in flight.
          const before = leads.filter((l) => l.stage === stage);
          const sum = (list: BoardLead[]) => list.reduce((acc, l) => acc + (l.value ?? 0), 0);
          const count = (totals[stage]?.count ?? before.length) + inStage.length - before.length;
          const total = (totals[stage]?.value ?? 0) + sum(inStage) - sum(before);
          const target = over === stage && dragging !== null && items.find((l) => l.id === dragging)?.stage !== stage;
          return (
            <section
              key={stage}
              data-stage={stage}
              aria-labelledby={`stage-${stage}`}
              onDragOver={(e) => {
                e.preventDefault();
                setOver(stage);
              }}
              onDragLeave={() => setOver((current) => (current === stage ? null : current))}
              onDrop={drop(stage)}
              className={cn(
                // Columns sit on the plane; the cards are the work units.
                "grid w-72 shrink-0 snap-start content-start gap-3 py-1 transition-colors duration-150",
                target && "bg-accent",
              )}
            >
              <header className="flex items-baseline justify-between gap-2 px-1">
                <h2 id={`stage-${stage}`} className="flex items-center gap-2 text-sm font-medium">
                  <Badge variant={STAGE_VARIANT[stage]}>{t(`stages.${stage}`)}</Badge> <span className="font-normal text-text-secondary tabular-nums">{count}</span>
                </h2>
                {total > 0 && <span className="text-xs text-muted-foreground tabular-nums">{money(total)}</span>}
              </header>
              {/* Long columns scroll on their own, so every stage stays in view. */}
              <ol className="-mr-1 grid max-h-[calc(100dvh-17rem)] gap-2 overflow-y-auto pr-1">
                {inStage.map((lead) => {
                  const overdue = lead.nextDue !== null && lead.nextDue < today;
                  return (
                    <li
                      key={lead.id}
                      draggable={!lead.managed}
                      onDragStart={(e) => {
                        if (touchDrag.current) return e.preventDefault();
                        e.dataTransfer.setData("text/plain", lead.id);
                        e.dataTransfer.effectAllowed = "move";
                        setDragging(lead.id);
                      }}
                      onDragEnd={endDrag}
                      className={cn(
                        "surface-panel grid gap-2 p-3 transition-[background-color,opacity] duration-150 hover:bg-accent",
                        !lead.managed && "cursor-grab active:cursor-grabbing",
                        dragging === lead.id && "opacity-50",
                                      )}
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <BlobAvatar seed={lead.id} label={lead.name} size={30} />
                        <div className="grid min-w-0 gap-0.5">
                          <Link href={`/contacts/${lead.id}`} className="truncate text-sm font-medium hover:underline">
                            {lead.name}
                          </Link>
                          {lead.company && <span className="truncate text-xs text-text-secondary">{lead.company}</span>}
                        </div>
                        {/* Touch and pen drag from the grip (the card itself keeps scrolling); the stage select is the accessible path. */}
                        {!lead.managed && (
                          <span
                            aria-hidden="true"
                            {...grip(lead)}
                            className="-my-1 -mr-1 ml-auto grid size-8 shrink-0 cursor-grab touch-none place-items-center rounded-xs text-muted-foreground transition-colors hover:text-foreground"
                          >
                            <GripVertical className="size-4" />
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-text-secondary">
                        {lead.value !== null && <span className="font-medium text-foreground tabular-nums">{money(lead.value)}</span>}
                        {lead.owner && <span>{lead.owner}</span>}
                        {lead.managed && <span>{t("card.managed")}</span>}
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
                        disabled={lead.managed}
                        onMove={(next) => move(lead, next)}
                        className="h-7 justify-self-start border-transparent bg-transparent px-2 text-xs text-text-secondary shadow-none hover:border-input focus-visible:border-ring"
                      />
                    </li>
                  );
                })}
              </ol>
              {target && <div aria-hidden="true" className="h-14 border border-dashed border-foreground" />}
              {inStage.length === 0 && <p className="px-1 text-xs text-muted-foreground">{t("emptyStage")}</p>}
            </section>
          );
        })}
      </div>
      {ghost &&
        createPortal(
          <div
            aria-hidden="true"
            className="surface-float pointer-events-none fixed z-50 max-w-60 truncate px-3 py-2 text-sm font-medium"
            style={{ left: ghost.x, top: ghost.y, transform: "translate(-50%, calc(-100% - 16px))" }}
          >
            {ghost.name}
          </div>,
          document.body,
        )}
    </>
  );
}
