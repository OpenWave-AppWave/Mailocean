"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { normaliseEmail } from "@/lib/contact-import";
import { withoutQueryValues } from "@/lib/db";
import { allowAgain, eraseFromLog } from "@/lib/mailing/queue";
import { requireMember } from "@/lib/session";
import { stillSignedIn } from "@/lib/team";

export async function eraseFromLogAction(email: string) {
  const { user, session } = await requireMember();
  const parsed = z.email().max(254).safeParse(typeof email === "string" ? email.trim() : email);
  if (!parsed.success) return { ok: false, error: "invalid_email" } as const;
  const result = await withoutQueryValues(eraseFromLog(normaliseEmail(parsed.data), (tx) => stillSignedIn(tx, user.id, session.id)));
  revalidatePath("/marketing/log");
  return result;
}

export async function allowAgainAction(id: string) {
  const { user, session } = await requireMember();
  if (!z.uuid().safeParse(id).success) return { ok: false, error: "not_found" } as const;
  const result = await withoutQueryValues(allowAgain(id, (tx) => stillSignedIn(tx, user.id, session.id)));
  revalidatePath("/marketing/log");
  return result;
}
