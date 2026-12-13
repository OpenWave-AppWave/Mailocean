import type { LEAD_STATUSES } from "@/db/schema";
import type { Pipeline } from "@/lib/hubspot";

/** MailOcean stages mapped to a pipeline: open stages by position, won and lost to the closed stages. */
export function suggestStageMap(pipeline: Pipeline): Record<(typeof LEAD_STATUSES)[number], string> {
  const open = pipeline.stages.filter((s) => !s.closed);
  const closed = pipeline.stages.filter((s) => s.closed);
  const won = closed.find((s) => s.probability === 1) ?? closed[0] ?? pipeline.stages.at(-1);
  const lost = closed.find((s) => s.probability === 0) ?? closed.find((s) => s !== won) ?? won;
  const pick = (i: number) => (open[Math.min(i, open.length - 1)] ?? pipeline.stages[0]).id;
  return { new: pick(0), in_progress: pick(1), meeting: pick(2), proposal: pick(3), won: won?.id ?? pick(0), lost: lost?.id ?? pick(0) };
}
