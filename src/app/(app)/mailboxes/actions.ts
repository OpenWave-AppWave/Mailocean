"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { z } from "zod";
import { setCampaignMailbox } from "@/lib/campaigns";
import { DAILY_CAP, discoverMailSettings } from "@/lib/mail-discovery";
import { nameFromEmail } from "@/lib/mailbox-import";
import { authorizeUrl, microsoftApp, newSignIn } from "@/lib/microsoft";
import { PENDING_TTL_MS, type PendingSignIn, pendingCookie, sealPending } from "@/lib/microsoft-signin";
import { type FoundServers,
  addMailbox,
  checkDomain,
  deleteMailbox,
  getMailbox,
  type MailboxSettings,
  setDmarcReportEmail,
  checkMailbox,
  pauseMailboxes,
  resumeMailboxes,
  updateMailbox,
} from "@/lib/mailboxes";
import { type Seen, withoutQueryValues } from "@/lib/db";
import { HOSTNAME } from "@/lib/net-guard";
import { toStorable } from "@/lib/contact-import";
import { withOwnPassword } from "@/lib/own-password";
import { allow } from "@/lib/rate-limit";
import { requireMember } from "@/lib/session";
import { requestWarmup, saveWarmup, stopWarmup, WARMUP_LIMITS } from "@/lib/warmup";

const hostname = z.string().trim().toLowerCase().max(253).regex(HOSTNAME);
const port = z.coerce.number().int().min(1).max(65535);
// Free text from a form or a CSV cell: no NUL or broken surrogates before Postgres.
const text = (max: number) => z.string().transform(toStorable).pipe(z.string().trim().min(1).max(max));
const email = z.email().max(254);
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

const id = z.uuid();
const bulkIds = z.array(id).min(1).max(1000);
// Each connection test or DNS check counts; 10 per member per minute keeps the app from being used as a scanner.
const underLimit = (memberId: string) => allow(`mail-test:${memberId}`, 10, 60_000);
// Logins tried with a password in an hour, by the form and the import together: about one full file, so that the app cannot
// become a password-guessing tool.
const underHour = (memberId: string) => allow(`mailbox-login-hour:${memberId}`, 250, 3_600_000);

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
  const parsed = email.safeParse(String(address ?? "").trim().toLowerCase());
  if (!parsed.success) return { ok: false, error: "invalid_email" } as const;
  if (!underLimit(user.id)) return { ok: false, error: "rate_limited" } as const;
  const discovery = await discoverMailSettings(parsed.data);
  // Microsoft 365 / Outlook.com: no servers or password, the form offers "Connect with Microsoft" instead.
  if (discovery.kind === "microsoft") return { ok: true, microsoft: true, email: parsed.data, configured: Boolean(await withoutQueryValues(microsoftApp())), cap: DAILY_CAP.microsoft } as const;
  return { ok: true, microsoft: false, email: parsed.data, ...discovery, cap: DAILY_CAP[discovery.provider] } as const;
}

/** `ownPassword`: the member's, needed for an address that was here before. */
export async function createMailboxAction(input: SettingsInput & { email: string; password: string }, ownPassword = "") {
  const { user, session } = await requireMember();
  const address = email.safeParse(String(input.email).trim().toLowerCase());
  const settings = settingsInput.safeParse(input);
  const password = z.string().min(1).max(512).safeParse(input.password);
  if (!address.success) return { ok: false, error: "invalid_email" } as const;
  if (!settings.success) return { ok: false, error: "invalid_settings" } as const;
  if (!password.success) return { ok: false, error: "password_required" } as const;
  if (!underLimit(user.id)) return { ok: false, error: "rate_limited" } as const;
  if (!underHour(user.id)) return { ok: false, error: "import_hour_limit" } as const;
  // Provider and the Microsoft refusal are decided on the server, not taken from the form.
  const added = { ...toSettings(settings.data), email: address.data, password: password.data };
  const result: Awaited<ReturnType<typeof addMailbox>> = ownPassword
    ? await withOwnPassword(ownPassword, (by, allowed) => addMailbox(by, added, { allowed }))
    : await withoutQueryValues(addMailbox({ id: user.id, sessionId: session.id }, added));
  if (!result.ok) return result;
  revalidatePath("/", "layout");
  return { ok: true, id: result.id } as const;
}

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
const importOptions = z.object({
  dailyLimit: z.number().int().min(1).max(2000),
  minIntervalMinutes: z.number().int().min(1).max(120),
  warmup: z.boolean(),
});

/** One row of a bulk import: the same checks and connection test as the form, plus a queued warm-up. Slow: called through `runLong`. */
export async function importMailboxAction(row: z.input<typeof importRow>, options: z.input<typeof importOptions>): Promise<{ ok: true; id: string } | { ok: false; error: string; servers?: FoundServers }> {
  const { user, session } = await requireMember();
  const parsed = importRow.safeParse({ ...row, email: String(row?.email ?? "").trim().toLowerCase() });
  const chosen = importOptions.safeParse(options);
  if (!parsed.success || !chosen.success) return { ok: false, error: "invalid_settings" } as const;
  const r = parsed.data;
  // Both servers or neither: a password is only sent where the member can see it will go.
  if (Boolean(r.smtpHost) !== Boolean(r.imapHost)) return { ok: false, error: "servers_pair" } as const;
  // A bulk import tests many logins: its own budget (the browser waits and retries when the minute is used up).
  if (!allow(`mailbox-import:${user.id}`, 60, 60_000)) return { ok: false, error: "rate_limited" } as const;
  if (!r.password) {
    // Without a password only Microsoft 365 rows can go on: they wait for "Sign in with Microsoft".
    const discovery = await discoverMailSettings(r.email);
    return { ok: false, error: discovery.kind === "microsoft" ? "microsoft_signin" : "password_required" } as const;
  }
  // After the minute, so that the retries do not use up the hour, and only what tries a password.
  if (!underHour(user.id)) return { ok: false, error: "import_hour_limit" } as const;
  const result = await withoutQueryValues(
    addMailbox({ id: user.id, sessionId: session.id }, {
      email: r.email,
      password: r.password,
      username: r.username ?? r.email,
      displayName: r.displayName ?? (nameFromEmail(r.email) || r.email),
      smtp: r.smtpHost ? { host: r.smtpHost, port: r.smtpPort ?? 465 } : undefined,
      imap: r.imapHost ? { host: r.imapHost, port: r.imapPort ?? 993 } : undefined,
      dailyLimit: r.dailyLimit ?? chosen.data.dailyLimit,
      minIntervalMinutes: chosen.data.minIntervalMinutes,
      signature: null,
    }),
  );
  if (!result.ok) return result;
  if (chosen.data.warmup) await withoutQueryValues(requestWarmup([result.id]));
  return { ok: true, id: result.id } as const;
}

/** "Test now": up to 20 s per protocol, called through `runLong`. */
export async function testMailboxAction(mailboxId: string) {
  const { user } = await requireMember();
  const parsedId = id.safeParse(mailboxId);
  if (!parsedId.success) return { ok: false, error: "not_found" } as const;
  if (!underLimit(user.id)) return { ok: false, error: "rate_limited" } as const;
  const result = await checkMailbox(parsedId.data);
  revalidatePath("/", "layout");
  return result;
}

/** `ownPassword`: the member's, needed when the server or the login changes. */
export async function updateMailboxAction(mailboxId: string, input: SettingsInput & { password: string }, ownPassword = "") {
  const { user, session } = await requireMember();
  const parsedId = id.safeParse(mailboxId);
  const settings = settingsInput.safeParse(input);
  const password = z.string().max(512).safeParse(input?.password ?? "");
  if (!parsedId.success) return { ok: false, error: "not_found" } as const;
  if (!settings.success || !password.success) return { ok: false, error: "invalid_settings" } as const;
  const current = await getMailbox(parsedId.data);
  if (!current) return { ok: false, error: "not_found" } as const;
  if (settings.data.dailyLimit > DAILY_CAP[current.provider]) return { ok: false, error: "limit_too_high" } as const;
  if (!underLimit(user.id)) return { ok: false, error: "rate_limited" } as const;
  if (password.data && !underHour(user.id)) return { ok: false, error: "import_hour_limit" } as const;
  const values = { ...toSettings(settings.data), password: password.data || null };
  const result = ownPassword
    ? await withOwnPassword(ownPassword, (by, allowed) => updateMailbox(by, parsedId.data, values, undefined, allowed))
    : await withoutQueryValues(updateMailbox({ id: user.id, sessionId: session.id }, parsedId.data, values));
  revalidatePath("/", "layout");
  return result;
}

/** No limit on how often: stopping always works. */
export async function pauseMailboxesAction(mailboxIds: string[]) {
  await requireMember();
  const parsed = bulkIds.safeParse(mailboxIds);
  const changed = parsed.success ? await withoutQueryValues(pauseMailboxes(parsed.data)) : 0;
  revalidatePath("/", "layout");
  return changed ? ({ ok: true, changed } as const) : ({ ok: false, error: "not_found" } as const);
}

export async function resumeMailboxesAction(seen: Seen[]) {
  await requireMember();
  const parsed = z.array(z.object({ id, at: z.date().nullable() })).min(1).max(1000).safeParse(seen);
  if (!parsed.success) return { ok: false, error: "not_found" } as const;
  const result = await withoutQueryValues(resumeMailboxes(parsed.data));
  revalidatePath("/", "layout");
  return result;
}

export async function deleteMailboxAction(mailboxId: string) {
  const { user } = await requireMember();
  const parsedId = id.safeParse(mailboxId);
  if (!parsedId.success) return { ok: false, error: "not_found" } as const;
  const result = await withoutQueryValues(deleteMailbox(user.id, parsedId.data));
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
  const { user } = await requireMember();
  const parsedId = id.safeParse(domainId);
  const parsedEmail = email.or(z.literal("")).safeParse(String(reportEmail ?? "").trim().toLowerCase());
  if (!parsedId.success) return { ok: false, error: "not_found" } as const;
  if (!parsedEmail.success) return { ok: false, error: "invalid_email" } as const;
  const result = await withoutQueryValues(setDmarcReportEmail(user.id, parsedId.data, parsedEmail.data || null));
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
  // Each start sends a probe through the mailbox (in the worker): the same budget as connection tests.
  if (!allow(`mail-test:${user.id}`, 10, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const result = await withoutQueryValues(saveWarmup(parsedId.data, parsed.data));
  revalidatePath("/", "layout");
  return result;
}

const bulkInput = z.object({ ids: bulkIds, action: z.enum(["warmup_on", "warmup_off"]) });

/** One action for many mailboxes from the list; warm-up starts are queued for the worker. */
export async function bulkMailboxAction(input: z.input<typeof bulkInput>) {
  const { user } = await requireMember();
  const parsed = bulkInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid_settings" } as const;
  const { ids, action } = parsed.data;
  if (action === "warmup_on" && !allow(`mailbox-bulk:${user.id}`, 20, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const changed = await withoutQueryValues(action === "warmup_on" ? requestWarmup(ids) : stopWarmup(ids));
  revalidatePath("/", "layout");
  return { ok: true, changed } as const;
}

const signInInput = z.object({
  email,
  displayName: text(100).optional(),
  dailyLimit: z.number().int().min(1).max(DAILY_CAP.microsoft),
  minIntervalMinutes: z.number().int().min(1).max(120),
  mode: z.enum(["add", "popup", "reconnect"]),
  mailboxId: id.optional(),
});

/**
 * Starts "Connect with Microsoft": an encrypted cookie named after a fresh state keeps the PKCE verifier and the
 * settings for the callback (10 minutes); the browser then goes to Microsoft with the address as login hint.
 */
export async function startMicrosoftSignInAction(input: z.input<typeof signInInput>) {
  const { user } = await requireMember();
  const parsed = signInInput.safeParse({ ...input, email: String(input.email ?? "").trim().toLowerCase() });
  if (!parsed.success) return { ok: false, error: "invalid_settings" } as const;
  if (!underLimit(user.id)) return { ok: false, error: "rate_limited" } as const;
  const app = await withoutQueryValues(microsoftApp());
  if (!app) return { ok: false, error: "microsoft_not_configured" } as const;
  const r = parsed.data;
  let address = r.email;
  if (r.mode === "reconnect") {
    const current = r.mailboxId ? await withoutQueryValues(getMailbox(r.mailboxId)) : null;
    if (!current || current.provider !== "microsoft") return { ok: false, error: "not_found" } as const;
    address = current.email;
  } else if ((await discoverMailSettings(address)).kind !== "microsoft") {
    return { ok: false, error: "not_microsoft" } as const;
  }
  const signIn = newSignIn();
  const pending: PendingSignIn = {
    state: signIn.state,
    verifier: signIn.verifier,
    memberId: user.id,
    email: address,
    displayName: r.displayName ?? (nameFromEmail(address) || address),
    dailyLimit: r.dailyLimit,
    minIntervalMinutes: r.minIntervalMinutes,
    mode: r.mode,
    mailboxId: r.mode === "reconnect" ? (r.mailboxId ?? null) : null,
    expiresAt: Date.now() + PENDING_TTL_MS,
  };
  (await cookies()).set(pendingCookie(signIn.state), sealPending(pending), {
    httpOnly: true,
    secure: process.env.BETTER_AUTH_URL?.startsWith("https://") ?? true,
    // Lax: the callback is a top-level GET navigation coming back from Microsoft.
    sameSite: "lax",
    path: "/api/microsoft",
    maxAge: PENDING_TTL_MS / 1000,
  });
  return { ok: true, url: authorizeUrl(app.clientId, signIn, address) } as const;
}

/** Adds this mailbox to a campaign's sending mailboxes, or takes it out. */
export async function setMailboxCampaignAction(mailboxId: string, campaignId: string, assigned: boolean, ownPassword = "") {
  await requireMember();
  if (!id.safeParse(mailboxId).success || !id.safeParse(campaignId).success) return { ok: false, error: "not_found" } as const;
  const on = assigned === true;
  const result = ownPassword ? await withOwnPassword(ownPassword, (_by, allowed) => setCampaignMailbox(campaignId, mailboxId, on, allowed)) : await setCampaignMailbox(campaignId, mailboxId, on);
  revalidatePath(`/mailboxes/${mailboxId}`);
  revalidatePath(`/campaigns/${campaignId}`);
  return result;
}
