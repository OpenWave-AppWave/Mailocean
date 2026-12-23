"use server";

import { z } from "zod";
import { withoutQueryValues } from "@/lib/db";
import { mailOf } from "@/lib/mailing/queue";
import { unsubscribe } from "@/lib/sending";

/** Public by design: the signed token is the authorisation. */
export async function unsubscribeAction(token: string, mail: string | null) {
  const parsed = z.string().max(100).safeParse(token);
  if (!parsed.success) return { ok: false } as const;
  return { ok: (await withoutQueryValues(unsubscribe(parsed.data, mailOf(mail)))).ok };
}
