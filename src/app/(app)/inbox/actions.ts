"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { REPLY_CATEGORIES } from "@/db/schema";
import { withoutQueryValues } from "@/lib/db";
import { draftMemberReply, MAX_REPLY_BODY, sendMemberReply } from "@/lib/member-reply";
import { allow } from "@/lib/rate-limit";
import { confirmFromJunk, setReplyCategory, setReplyHandled } from "@/lib/replies";
import { writeValueOpening } from "@/lib/reply-ai";
import { requireMember } from "@/lib/session";
import { dismissValue, type ValueOpener } from "@/lib/value-message";

const id = z.uuid();
const refresh = () => revalidatePath("/", "layout");

export async function setCategoryAction(replyId: string, category: string) {
  const { user } = await requireMember();
  const parsed = z.enum(REPLY_CATEGORIES).safeParse(category);
  if (!id.safeParse(replyId).success || !parsed.success) return { ok: false, error: "not_found" } as const;
  if (!allow(`reply-category:${user.id}`, 30, 60_000)) return { ok: false, error: "rate_limited" } as const;
  // A "no" may ask the AI for the opening of the value message: out of the hour's drafts. Without it the message has none.
  const opener: ValueOpener = async (input) => (allow(`reply-draft:${user.id}`, 30, 60 * 60 * 1000) ? writeValueOpening(input) : { ok: false, error: "ai_failed" });
  const result = await withoutQueryValues(setReplyCategory(replyId, parsed.data, opener));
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

export async function confirmFromJunkAction(replyId: string) {
  await requireMember();
  if (!id.safeParse(replyId).success) return { ok: false, error: "not_found" } as const;
  const result = await confirmFromJunk(replyId);
  refresh();
  return result;
}

const valueInput = z.object({ keepImage: z.boolean(), keepAttachment: z.boolean() }).optional();

/** `value` is set when the message is a campaign's value message; then `messageId` is that draft's id. */
export async function sendReplyAction(messageId: string, replyId: string, body: string, value?: { keepImage: boolean; keepAttachment: boolean }) {
  const { user } = await requireMember();
  const text = z.string().min(1).max(MAX_REPLY_BODY).safeParse(body);
  const extras = valueInput.safeParse(value);
  if (!id.safeParse(messageId).success || !id.safeParse(replyId).success || !extras.success) return { ok: false, error: "not_found" } as const;
  if (!text.success) return { ok: false, error: "invalid_body" } as const;
  if (!allow(`reply-send:${user.id}`, 20, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const result = await withoutQueryValues(sendMemberReply({ id: messageId, replyId, body: text.data, memberId: user.id, value: extras.data }));
  refresh();
  return result;
}

export async function dismissValueAction(draftId: string) {
  const { user } = await requireMember();
  if (!id.safeParse(draftId).success) return { ok: false, error: "not_found" } as const;
  const result = await dismissValue(draftId, user.id);
  refresh();
  return result;
}

export async function draftReplyAction(replyId: string) {
  const { user } = await requireMember();
  if (!id.safeParse(replyId).success) return { ok: false, error: "not_found" } as const;
  if (!allow(`reply-draft:${user.id}`, 30, 60 * 60 * 1000)) return { ok: false, error: "rate_limited" } as const;
  return withoutQueryValues(draftMemberReply(replyId));
}
