"use server";

import { z } from "zod";
import { MAIL_STREAMS } from "@/db/schema";
import { withoutQueryValues } from "@/lib/db";
import { resumePlan } from "@/lib/resume-plan";
import { requireMember } from "@/lib/session";

const paused = z.union([
  z.object({ kind: z.enum(["campaign", "newsletter", "brand"]), id: z.uuid() }),
  z.object({ kind: z.literal("mailboxes"), ids: z.array(z.uuid()).min(1).max(1000) }),
  z.object({ kind: z.literal("sender"), id: z.uuid(), stream: z.enum(MAIL_STREAMS) }),
]);

/** What the question before a resume says; null: not paused any more. */
export async function resumePlanAction(what: z.input<typeof paused>) {
  await requireMember();
  const parsed = paused.safeParse(what);
  return parsed.success ? withoutQueryValues(resumePlan(parsed.data)) : null;
}
