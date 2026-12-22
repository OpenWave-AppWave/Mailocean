"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { withoutQueryValues } from "@/lib/db";
import { approveProposal, rejectProposal } from "@/lib/decisions";
import { requireMember } from "@/lib/session";

const input = z.object({ id: z.uuid(), version: z.iso.datetime() });

/** `version`: the contact as the page showed it. */
export async function decideAction(approve: boolean, proposal: z.input<typeof input>) {
  const { user } = await requireMember();
  const parsed = input.safeParse(proposal);
  if (!parsed.success) return { ok: false, error: "invalid" } as const;
  const { id, version } = parsed.data;
  const result = await withoutQueryValues(approve === true ? approveProposal(user.id, id, version) : rejectProposal(user.id, id));
  // Also after a refusal: the page then shows what changed.
  revalidatePath("/", "layout");
  return result;
}
