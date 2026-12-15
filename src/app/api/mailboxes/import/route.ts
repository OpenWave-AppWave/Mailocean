import { z } from "zod";
import { memberForRequest, unauthorized } from "@/lib/api-auth";
import { withoutQueryValues } from "@/lib/db";
import { discoverMailSettings } from "@/lib/mail-discovery";
import { nameFromEmail } from "@/lib/mailbox-import";
import { email, hostname, port, text } from "@/lib/mailbox-input";
import { addMailbox } from "@/lib/mailboxes";
import { allow } from "@/lib/rate-limit";
import { requestWarmup } from "@/lib/warmup";

const importRow = z.object({
  email,
  password: z.string().trim().max(512).optional(),
  username: text(254).optional(),
  displayName: text(100).optional(),
  smtpHost: hostname.optional(),
  smtpPort: port.optional(),
  imapHost: hostname.optional(),
  imapPort: port.optional(),
  dailyLimit: z.number().int().min(1).max(2000).optional(),
});
const body = z.object({
  row: importRow,
  options: z.object({
    dailyLimit: z.number().int().min(1).max(2000),
    minIntervalMinutes: z.number().int().min(1).max(120),
    warmup: z.boolean(),
  }),
});

/**
 * One row of a bulk import (feature 018, moved out of the Server Action queue in 022 so several rows run at once and
 * the rest of the app stays usable): the same checks and connection test as the form, plus a queued warm-up.
 */
export async function POST(request: Request) {
  const user = await memberForRequest(request);
  if (!user) return unauthorized();
  const json = await request.json().catch(() => null);
  const parsed = body.safeParse(json && { ...json, row: { ...json.row, email: String(json.row?.email ?? "").trim().toLowerCase() } });
  if (!parsed.success) return Response.json({ ok: false, error: "invalid_settings" });
  const { row: r, options } = parsed.data;
  // Both servers or neither: a password is only sent where the member can see it will go.
  if (Boolean(r.smtpHost) !== Boolean(r.imapHost)) return Response.json({ ok: false, error: "servers_pair" });
  // A bulk import tests many logins: its own budget (the browser waits and retries when the minute is used up),
  // capped per hour at about one full file so the app cannot become a password-guessing tool.
  // The minute is checked first, so the browser's retries after "rate_limited" do not use up the hour.
  if (!allow(`mailbox-import:${user.id}`, 60, 60_000)) return Response.json({ ok: false, error: "rate_limited" });
  if (!allow(`mailbox-import-hour:${user.id}`, 250, 3_600_000)) return Response.json({ ok: false, error: "import_hour_limit" });
  if (!r.password) {
    // Without a password only Microsoft 365 rows can go on: they wait for "Sign in with Microsoft".
    const discovery = await discoverMailSettings(r.email);
    return Response.json({ ok: false, error: discovery.kind === "microsoft" ? "microsoft_signin" : "password_required" });
  }
  const result = await withoutQueryValues(
    addMailbox(user.id, {
      email: r.email,
      password: r.password,
      username: r.username ?? r.email,
      displayName: r.displayName ?? (nameFromEmail(r.email) || r.email),
      smtp: r.smtpHost ? { host: r.smtpHost, port: r.smtpPort ?? 465 } : undefined,
      imap: r.imapHost ? { host: r.imapHost, port: r.imapPort ?? 993 } : undefined,
      dailyLimit: r.dailyLimit ?? options.dailyLimit,
      minIntervalMinutes: options.minIntervalMinutes,
      signature: null,
    }),
  );
  if (!result.ok) return Response.json(result);
  if (options.warmup) await withoutQueryValues(requestWarmup([result.id]));
  return Response.json({ ok: true, id: result.id });
}
