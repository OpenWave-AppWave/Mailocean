"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { LEAD_STATUSES, REPLY_CATEGORIES } from "@/db/schema";
import { withoutQueryValues } from "@/lib/db";
import { setLeadStatus, setReplyCategory, setReplyHandled } from "@/lib/replies";
import { requireMember } from "@/lib/session";

const id = z.uuid();
const refresh = () => revalidatePath("/", "layout");

export async function setCategoryAction(replyId: string, category: string) {
  await requireMember();
  const parsed = z.enum(REPLY_CATEGORIES).safeParse(category);
  if (!id.safeParse(replyId).success || !parsed.success) return { ok: false, error: "not_found" } as const;
  const result = await withoutQueryValues(setReplyCategory(replyId, parsed.data));
  refresh();
  return result;
}

export async function setHandledAction(replyId: string, handled: boolean) {
  await requireMember();
  if (!id.safeParse(replyId).success) return { ok: false, error: "not_found" } as const;
  const result = await setReplyHandled(replyId, handled === true);
  refresh();
  return result;
}

export async function setLeadStatusAction(contactId: string, status: string) {
  await requireMember();
  const parsed = z.enum(LEAD_STATUSES).or(z.literal("")).safeParse(status);
  if (!id.safeParse(contactId).success || !parsed.success) return { ok: false, error: "not_found" } as const;
  const result = await setLeadStatus(contactId, parsed.data || null);
  refresh();
  return result;
}
