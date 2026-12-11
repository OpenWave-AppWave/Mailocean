"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { LEAD_STATUSES, REPLY_CATEGORIES } from "@/db/schema";
import { withoutQueryValues } from "@/lib/db";
import { draftMemberReply, MAX_REPLY_BODY, sendMemberReply } from "@/lib/member-reply";
import { allow } from "@/lib/rate-limit";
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

export async function sendReplyAction(messageId: string, replyId: string, body: string) {
  const { user } = await requireMember();
  const text = z.string().min(1).max(MAX_REPLY_BODY).safeParse(body);
  if (!id.safeParse(messageId).success || !id.safeParse(replyId).success) return { ok: false, error: "not_found" } as const;
  if (!text.success) return { ok: false, error: "invalid_body" } as const;
  if (!allow(`reply-send:${user.id}`, 20, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const result = await withoutQueryValues(sendMemberReply({ id: messageId, replyId, body: text.data, memberId: user.id }));
  refresh();
  return result;
}

export async function draftReplyAction(replyId: string) {
  const { user } = await requireMember();
  if (!id.safeParse(replyId).success) return { ok: false, error: "not_found" } as const;
  if (!allow(`reply-draft:${user.id}`, 30, 60 * 60 * 1000)) return { ok: false, error: "rate_limited" } as const;
  return withoutQueryValues(draftMemberReply(replyId));
}
