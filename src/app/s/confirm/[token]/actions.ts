"use server";

import { headers } from "next/headers";
import { withoutQueryValues } from "@/lib/db";
import { confirmSignup } from "@/lib/mailing/subscribers";
import { allow, clientIp } from "@/lib/rate-limit";

/** Public by design: whoever has the token got the mail. */
export async function confirmSignupAction(token: string) {
  if (typeof token !== "string" || !allow(`signup-confirm:${clientIp(await headers())}`, 30, 10 * 60_000)) return { ok: false };
  return withoutQueryValues(confirmSignup(token));
}
