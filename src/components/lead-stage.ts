import type { LEAD_STATUSES } from "@/db/schema";

/** One map from a lead stage to its Badge / TimelineList mark (DESIGN.md v3 stage ramp): the journey on the ramp, the
 * exit (lost) in its status colour; won ends on the ramp's shore step, the success hue. */
export const STAGE_VARIANT = {
  new: "stage1",
  in_progress: "stage2",
  meeting: "stage3",
  proposal: "stage4",
  won: "stage6",
  lost: "danger",
} as const satisfies Record<(typeof LEAD_STATUSES)[number], string>;
