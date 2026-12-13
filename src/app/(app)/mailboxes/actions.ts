"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { DAILY_CAP, discoverMailSettings } from "@/lib/mail-discovery";
import { toStorable } from "@/lib/contact-import";
import { nameFromEmail } from "@/lib/mailbox-import";
import {
  addMailbox,
  checkDomain,
  checkMailbox,
  deleteMailbox,
  getMailbox,
  type MailboxSettings,
  setDmarcReportEmail,
  setMailboxPaused,
  updateMailbox,
} from "@/lib/mailboxes";
import { withoutQueryValues } from "@/lib/db";
import { allow } from "@/lib/rate-limit";
import { requireMember } from "@/lib/session";
import { setWarmup, WARMUP_LIMITS } from "@/lib/warmup";

const hostname = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .regex(/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/);
const port = z.coerce.number().int().min(1).max(65535);
// Free text from a form or a CSV cell: no NUL or broken surrogates before Postgres.
const text = (max: number) => z.string().transform(toStorable).pipe(z.string().trim().min(1).max(max));
const settingsInput = z.object({
  displayName: text(100),
  smtpHost: hostname,
  smtpPort: port,
  imapHost: hostname,
  imapPort: port,
  username: text(254),
  dailyLimit: z.coerce.number().int().min(1).max(2000),
  minIntervalMinutes: z.coerce.number().int().min(1).max(120),
  signature: z.string().max(2000).transform((s) => s.trim() || null),
});
export type SettingsInput = z.input<typeof settingsInput>;

const email = z.email().max(254);
const id = z.uuid();
// Each connection test or DNS check counts; 10 per member per minute keeps the app from being used as a scanner.
const underLimit = (memberId: string) => allow(`mail-test:${memberId}`, 10, 60_000);

const toSettings = (s: z.output<typeof settingsInput>): MailboxSettings => ({
  displayName: s.displayName,
  smtp: { host: s.smtpHost, port: s.smtpPort },
  imap: { host: s.imapHost, port: s.imapPort },
  username: s.username,
  dailyLimit: s.dailyLimit,
  minIntervalMinutes: s.minIntervalMinutes,
  signature: s.signature,
});

export async function discoverMailboxAction(address: string) {
  const { user } = await requireMember();
  const parsed = email.safeParse(address.trim().toLowerCase());
  if (!parsed.success) return { ok: false, error: "invalid_email" } as const;
  if (!underLimit(user.id)) return { ok: false, error: "rate_limited" } as const;
  const discovery = await discoverMailSettings(parsed.data);
  if (discovery.kind === "microsoft") return { ok: false, error: "microsoft_unsupported" } as const;
  return { ok: true, email: parsed.data, ...discovery, cap: DAILY_CAP[discovery.provider] } as const;
}

export async function createMailboxAction(input: SettingsInput & { email: string; password: string }) {
  const { user } = await requireMember();
  const address = email.safeParse(String(input.email).trim().toLowerCase());
  const settings = settingsInput.safeParse(input);
  const password = z.string().min(1).max(512).safeParse(input.password);
  if (!address.success) return { ok: false, error: "invalid_email" } as const;
  if (!settings.success) return { ok: false, error: "invalid_settings" } as const;
  if (!password.success) return { ok: false, error: "password_required" } as const;
  if (!underLimit(user.id)) return { ok: false, error: "rate_limited" } as const;
  // Provider and the Microsoft refusal are decided on the server, not taken from the form.
  const result = await withoutQueryValues(addMailbox(user.id, { ...toSettings(settings.data), email: address.data, password: password.data }));
  if (!result.ok) return result;
  revalidatePath("/", "layout");
  return { ok: true, id: result.id } as const;
}

const importRow = z.object({
  email,
  password: z.string().trim().min(1).max(512),
  username: text(254).optional(),
  displayName: text(100).optional(),
  smtpHost: hostname.optional(),
  smtpPort: port.optional(),
  imapHost: hostname.optional(),
  imapPort: port.optional(),
  dailyLimit: z.number().int().min(1).max(2000).optional(),
});
const importOptions = z.object({
  dailyLimit: z.number().int().min(1).max(2000),
  minIntervalMinutes: z.number().int().min(1).max(120),
  warmup: z.boolean(),
});

/** One row of a bulk import: the same checks and connection test as the form, plus optional warm-up. */
export async function importMailboxAction(row: z.input<typeof importRow>, options: z.input<typeof importOptions>) {
  const { user } = await requireMember();
  const parsed = importRow.safeParse({ ...row, email: String(row.email ?? "").trim().toLowerCase() });
  const chosen = importOptions.safeParse(options);
  if (!parsed.success || !chosen.success) return { ok: false, error: "invalid_settings" } as const;
  const r = parsed.data;
  // Both servers or neither: a password is only sent where the member can see it will go.
  if (Boolean(r.smtpHost) !== Boolean(r.imapHost)) return { ok: false, error: "servers_pair" } as const;
  // A bulk import tests many logins: its own budget (the browser waits and retries when the minute is used up),
  // capped per hour at about one full file so the app cannot become a password-guessing tool.
  if (!allow(`mailbox-import-hour:${user.id}`, 250, 3_600_000)) return { ok: false, error: "import_hour_limit" } as const;
  if (!allow(`mailbox-import:${user.id}`, 30, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const smtp = r.smtpHost ? { host: r.smtpHost, port: r.smtpPort ?? 465 } : undefined;
  const imap = r.imapHost ? { host: r.imapHost, port: r.imapPort ?? 993 } : undefined;
  const result = await withoutQueryValues(
    addMailbox(user.id, {
      email: r.email,
      password: r.password,
      username: r.username ?? r.email,
      displayName: r.displayName ?? (nameFromEmail(r.email) || r.email),
      smtp,
      imap,
      dailyLimit: r.dailyLimit ?? chosen.data.dailyLimit,
      minIntervalMinutes: chosen.data.minIntervalMinutes,
      signature: null,
    }),
  );
  if (!result.ok) return result;
  let warmup: string | null = null;
  if (chosen.data.warmup) {
    const started = await withoutQueryValues(setWarmup(result.id, { enabled: true, dailyMax: 20, replyRate: 30 }));
    if (!started.ok) warmup = started.error;
  }
  revalidatePath("/", "layout");
  return { ok: true, id: result.id, warmup } as const;
}

export async function updateMailboxAction(mailboxId: string, input: SettingsInput & { password: string }) {
  const { user } = await requireMember();
  const parsedId = id.safeParse(mailboxId);
  const settings = settingsInput.safeParse(input);
  const password = z.string().max(512).safeParse(input.password ?? "");
  if (!parsedId.success) return { ok: false, error: "not_found" } as const;
  if (!settings.success || !password.success) return { ok: false, error: "invalid_settings" } as const;
  const current = await getMailbox(parsedId.data);
  if (!current) return { ok: false, error: "not_found" } as const;
  if (settings.data.dailyLimit > DAILY_CAP[current.provider]) return { ok: false, error: "limit_too_high" } as const;
  if (!underLimit(user.id)) return { ok: false, error: "rate_limited" } as const;
  const result = await updateMailbox(parsedId.data, { ...toSettings(settings.data), password: password.data || null });
  revalidatePath("/", "layout");
  return result;
}

export async function testMailboxAction(mailboxId: string) {
  const { user } = await requireMember();
  const parsedId = id.safeParse(mailboxId);
  if (!parsedId.success) return { ok: false, error: "not_found" } as const;
  if (!underLimit(user.id)) return { ok: false, error: "rate_limited" } as const;
  const result = await checkMailbox(parsedId.data);
  revalidatePath("/", "layout");
  return result;
}

export async function setMailboxPausedAction(mailboxId: string, paused: boolean) {
  await requireMember();
  const parsedId = id.safeParse(mailboxId);
  if (!parsedId.success) return { ok: false, error: "not_found" } as const;
  const result = await setMailboxPaused(parsedId.data, paused === true);
  revalidatePath("/", "layout");
  return result;
}

export async function deleteMailboxAction(mailboxId: string) {
  await requireMember();
  const parsedId = id.safeParse(mailboxId);
  if (!parsedId.success) return { ok: false, error: "not_found" } as const;
  const result = await deleteMailbox(parsedId.data);
  revalidatePath("/", "layout");
  return result;
}

export async function checkDomainAction(domainId: string) {
  const { user } = await requireMember();
  const parsedId = id.safeParse(domainId);
  if (!parsedId.success) return { ok: false, error: "not_found" } as const;
  if (!underLimit(user.id)) return { ok: false, error: "rate_limited" } as const;
  const result = await checkDomain(parsedId.data);
  revalidatePath("/", "layout");
  return result;
}

export async function updateDomainAction(domainId: string, reportEmail: string) {
  await requireMember();
  const parsedId = id.safeParse(domainId);
  const parsedEmail = email.or(z.literal("")).safeParse(reportEmail.trim().toLowerCase());
  if (!parsedId.success) return { ok: false, error: "not_found" } as const;
  if (!parsedEmail.success) return { ok: false, error: "invalid_email" } as const;
  const result = await setDmarcReportEmail(parsedId.data, parsedEmail.data || null);
  revalidatePath(`/domains/${parsedId.data}`);
  return result;
}

const warmupInput = z.object({
  enabled: z.boolean(),
  dailyMax: z.coerce.number().int().min(WARMUP_LIMITS.dailyMax.min).max(WARMUP_LIMITS.dailyMax.max),
  replyRate: z.coerce.number().int().min(WARMUP_LIMITS.replyRate.min).max(WARMUP_LIMITS.replyRate.max),
});

export async function setWarmupAction(mailboxId: string, input: z.input<typeof warmupInput>) {
  const { user } = await requireMember();
  const parsedId = id.safeParse(mailboxId);
  const parsed = warmupInput.safeParse(input);
  if (!parsedId.success) return { ok: false, error: "not_found" } as const;
  if (!parsed.success) return { ok: false, error: "invalid_warmup" } as const;
  // Turning warm-up on sends a probe through the mailbox: the same budget as connection tests.
  if (!allow(`mail-test:${user.id}`, 10, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const result = await withoutQueryValues(setWarmup(parsedId.data, parsed.data));
  revalidatePath(`/mailboxes/${parsedId.data}`);
  return result;
}
