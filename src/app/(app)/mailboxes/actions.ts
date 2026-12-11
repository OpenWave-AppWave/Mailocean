"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { DAILY_CAP, discoverMailSettings } from "@/lib/mail-discovery";
import {
  checkDomain,
  checkMailbox,
  connectMailbox,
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
const settingsInput = z.object({
  displayName: z.string().trim().min(1).max(100),
  smtpHost: hostname,
  smtpPort: port,
  imapHost: hostname,
  imapPort: port,
  username: z.string().trim().min(1).max(254),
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
  const discovery = await discoverMailSettings(address.data);
  if (discovery.kind === "microsoft") return { ok: false, error: "microsoft_unsupported" } as const;
  if (settings.data.dailyLimit > DAILY_CAP[discovery.provider]) return { ok: false, error: "limit_too_high" } as const;

  const result = await connectMailbox(user.id, {
    ...toSettings(settings.data),
    email: address.data,
    provider: discovery.provider,
    password: password.data,
  });
  if (!result.ok) return result;
  await checkDomain(result.domainId).catch(() => undefined);
  revalidatePath("/", "layout");
  return { ok: true, id: result.id } as const;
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
