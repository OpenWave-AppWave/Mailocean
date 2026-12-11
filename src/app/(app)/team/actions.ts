"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireMember } from "@/lib/session";
import { createInvite, deactivateMember, reactivateMember, revokeInvite, setTemporaryPassword } from "@/lib/team";

export type InviteState = { error?: string; email?: string; link?: string; expiresAt?: string };

const memberId = z.string().min(1).max(100);

export async function createInviteAction(_state: InviteState, form: FormData): Promise<InviteState> {
  const { user } = await requireMember();
  const email = z.email().max(254).safeParse(String(form.get("email") ?? "").trim());
  if (!email.success) return { error: "invalid_email" };
  const result = await createInvite(user.id, email.data);
  if (!result.ok) return { error: result.error };
  revalidatePath("/team");
  // Built from the configured public URL, never from the Host header (no poisoned links).
  const link = new URL(`/invite/${result.token}`, process.env.BETTER_AUTH_URL).toString();
  return { email: email.data.toLowerCase(), link, expiresAt: result.expiresAt.toISOString() };
}

export async function revokeInviteAction(form: FormData) {
  const { user } = await requireMember();
  const id = z.uuid().safeParse(form.get("inviteId"));
  if (id.success) await revokeInvite(user.id, id.data);
  revalidatePath("/team");
}

export async function setTemporaryPasswordAction(targetId: string) {
  const { user } = await requireMember();
  const id = memberId.safeParse(targetId);
  if (!id.success) return { ok: false, error: "not_found" } as const;
  const result = await setTemporaryPassword(user.id, id.data);
  revalidatePath("/team");
  return result;
}

export async function deactivateMemberAction(targetId: string) {
  const { user } = await requireMember();
  const id = memberId.safeParse(targetId);
  if (!id.success) return { ok: false, error: "not_found" } as const;
  const result = await deactivateMember(user.id, id.data);
  revalidatePath("/team");
  return result;
}

export async function reactivateMemberAction(targetId: string) {
  const { user } = await requireMember();
  const id = memberId.safeParse(targetId);
  if (!id.success) return { ok: false, error: "not_found" } as const;
  const result = await reactivateMember(user.id, id.data);
  revalidatePath("/team");
  return result;
}
