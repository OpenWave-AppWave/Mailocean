import { randomUUID } from "node:crypto";
import { and, asc, eq, ne, sql } from "drizzle-orm";
import { mailbox, sendingDomain, user } from "@/db/schema";
import { secret } from "@/lib/app-secrets";
import { db } from "@/lib/db";
import { checkDomainDns, DKIM_SELECTOR, generateDkimKeyPair } from "@/lib/domain-auth";
import { type ConnectionResult, type Credentials, testConnection } from "@/lib/mail-connection";
import { DAILY_CAP, discoverMailSettings, type MailServer, type Provider } from "@/lib/mail-discovery";
import { decryptSecret, encryptSecret } from "@/lib/secrets";
import { actorIsActive, isUniqueViolation, normalizeEmail, type Result } from "@/lib/team";

export type MailboxSettings = {
  displayName: string;
  smtp: MailServer;
  imap: MailServer;
  username: string;
  dailyLimit: number;
  minIntervalMinutes: number;
  signature: string | null;
};
export type Tester = (smtp: MailServer, imap: MailServer, credentials: Credentials) => Promise<ConnectionResult>;

const passwordAad = (id: string) => `mailbox:${id}:password`;
const dkimAad = (id: string) => `domain:${id}:dkim`;
const firstError = (result: ConnectionResult) => (result.smtp ? `smtp_${result.smtp}` : result.imap ? `imap_${result.imap}` : null);
const statusFor = (result: ConnectionResult) =>
  result.smtp === "wrong_password" || result.imap === "wrong_password" ? ("auth_failed" as const) : ("connection_failed" as const);

/** The sending domain for an address, created with a fresh DKIM key the first time. */
async function domainFor(actorId: string, email: string) {
  const name = email.split("@")[1];
  const [existing] = await db.select({ id: sendingDomain.id }).from(sendingDomain).where(eq(sendingDomain.name, name));
  if (existing) return existing.id;
  const id = randomUUID();
  const { publicKey, privateKey } = generateDkimKeyPair();
  await db
    .insert(sendingDomain)
    .values({ id, name, dkimSelector: DKIM_SELECTOR, dkimPublicKey: publicKey, dkimPrivateKey: encryptSecret(privateKey, dkimAad(id)), createdById: actorId })
    .onConflictDoNothing();
  const [created] = await db.select({ id: sendingDomain.id }).from(sendingDomain).where(eq(sendingDomain.name, name));
  return created.id;
}

/** Tests SMTP and IMAP with the given password and stores the mailbox only when both logins work. */
export async function connectMailbox(
  actorId: string,
  input: { email: string; provider: Provider; password: string } & MailboxSettings,
  tester: Tester = testConnection,
): Promise<Result<{ id: string; domainId: string }>> {
  const email = normalizeEmail(input.email);
  const [existing] = await db.select({ id: mailbox.id }).from(mailbox).where(eq(mailbox.email, email));
  if (existing) return { ok: false, error: "already_connected" };
  const tested = await tester(input.smtp, input.imap, { username: input.username, password: input.password });
  const error = firstError(tested);
  if (error) return { ok: false, error };

  const domainId = await domainFor(actorId, email);
  const id = randomUUID();
  try {
    const stored = await db.transaction(async (tx) => {
      if (!(await actorIsActive(tx, actorId))) return false;
      await tx.insert(mailbox).values({
        id,
        email,
        domainId,
        provider: input.provider,
        displayName: input.displayName,
        smtpHost: input.smtp.host,
        smtpPort: input.smtp.port,
        imapHost: input.imap.host,
        imapPort: input.imap.port,
        username: input.username,
        password: encryptSecret(input.password, passwordAad(id)),
        dailyLimit: input.dailyLimit,
        minIntervalMinutes: input.minIntervalMinutes,
        signature: input.signature,
        status: "ok",
        checkedAt: new Date(),
        createdById: actorId,
      });
      return true;
    });
    if (!stored) return { ok: false, error: "unauthorized" };
  } catch (cause) {
    if (isUniqueViolation(cause)) return { ok: false, error: "already_connected" };
    throw cause;
  }
  return { ok: true, id, domainId };
}

const HOSTNAME = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;

export type NewMailbox = Omit<MailboxSettings, "smtp" | "imap"> & { email: string; password: string; smtp?: MailServer; imap?: MailServer };

/**
 * Adds one mailbox, from the form or a bulk import: the provider (and the Microsoft refusal) comes from discovery,
 * missing servers too; the daily limit must fit the provider; both logins are tested before anything is stored.
 * The domain's DNS is checked unless that happened in the last 10 minutes (a bulk import shares domains).
 */
export async function addMailbox(
  actorId: string,
  input: NewMailbox,
  deps: { discover?: typeof discoverMailSettings; tester?: Tester; checkDns?: (domainId: string) => Promise<unknown> } = {},
): Promise<Result<{ id: string; domainId: string }>> {
  const discovery = await (deps.discover ?? discoverMailSettings)(input.email);
  if (discovery.kind === "microsoft") return { ok: false, error: "microsoft_unsupported" };
  if (input.dailyLimit > DAILY_CAP[discovery.provider]) return { ok: false, error: "limit_too_high" };
  const smtp = input.smtp ?? discovery.smtp;
  const imap = input.imap ?? discovery.imap;
  // Discovered names come from DNS the domain owner controls: the same shape check as typed ones.
  if (!smtp || !imap || !HOSTNAME.test(smtp.host) || !HOSTNAME.test(imap.host)) return { ok: false, error: "servers_unknown" };
  const result = await connectMailbox(actorId, { ...input, smtp, imap, provider: discovery.provider }, deps.tester);
  if (!result.ok) return result;
  const [domain] = await db.select({ checkedAt: sendingDomain.dnsCheckedAt }).from(sendingDomain).where(eq(sendingDomain.id, result.domainId));
  if (!domain?.checkedAt || Date.now() - domain.checkedAt.getTime() > 10 * 60_000) {
    // DNS trouble never undoes a connected mailbox; the domain page shows the result of the next check.
    await (deps.checkDns ?? checkDomain)(result.domainId).catch(() => undefined);
  }
  return result;
}

/** Updates settings; connection fields or a new password are re-tested before they are saved. */
export async function updateMailbox(
  id: string,
  input: MailboxSettings & { password: string | null },
  tester: Tester = testConnection,
): Promise<Result> {
  const [current] = await db.select().from(mailbox).where(eq(mailbox.id, id));
  if (!current) return { ok: false, error: "not_found" };
  const serverChanged =
    current.smtpHost !== input.smtp.host ||
    current.smtpPort !== input.smtp.port ||
    current.imapHost !== input.imap.host ||
    current.imapPort !== input.imap.port;
  // The stored password only ever goes to the servers it was saved for; a new server needs the password typed again.
  if (serverChanged && input.password === null) return { ok: false, error: "password_required" };
  const connectionChanged = serverChanged || input.password !== null || current.username !== input.username;
  const password = input.password ?? decryptSecret(current.password, passwordAad(id));
  if (connectionChanged) {
    const error = firstError(await tester(input.smtp, input.imap, { username: input.username, password }));
    if (error) return { ok: false, error };
  }
  await db
    .update(mailbox)
    .set({
      displayName: input.displayName,
      smtpHost: input.smtp.host,
      smtpPort: input.smtp.port,
      imapHost: input.imap.host,
      imapPort: input.imap.port,
      username: input.username,
      dailyLimit: input.dailyLimit,
      minIntervalMinutes: input.minIntervalMinutes,
      signature: input.signature,
      updatedAt: new Date(),
      ...(connectionChanged && { password: encryptSecret(password, passwordAad(id)), status: "ok" as const, statusDetail: null, checkedAt: new Date() }),
      // Another login may not receive this address: warm-up must prove it again (feature 009).
      ...(connectionChanged && { warmupEnabled: false }),
      // Another IMAP account or server: its UIDs mean nothing for the old cursor.
      ...((current.imapHost !== input.imap.host || current.imapPort !== input.imap.port || current.username !== input.username) && { imapUidValidity: null, imapLastUid: null }),
    })
    .where(eq(mailbox.id, id));
  return { ok: true };
}

/** Logs in with the stored password and records the health status. */
export async function checkMailbox(id: string, tester: Tester = testConnection): Promise<Result<{ status: string; detail: string | null }>> {
  const [current] = await db.select().from(mailbox).where(eq(mailbox.id, id));
  if (!current) return { ok: false, error: "not_found" };
  const result = await tester(
    { host: current.smtpHost, port: current.smtpPort },
    { host: current.imapHost, port: current.imapPort },
    { username: current.username, password: decryptSecret(current.password, passwordAad(id)) },
  );
  const detail = firstError(result);
  const status = detail ? statusFor(result) : "ok";
  await db.update(mailbox).set({ status, statusDetail: detail, checkedAt: new Date() }).where(eq(mailbox.id, id));
  return { ok: true, status, detail };
}

/** Runs `task` over `ids` with a few in parallel; one failing item is logged and does not stop the rest. */
async function forEachLimited(job: string, ids: string[], task: (id: string) => Promise<unknown>, onError?: (id: string) => Promise<unknown>) {
  let next = 0;
  const lane = async () => {
    while (next < ids.length) {
      const id = ids[next++];
      try {
        await task(id);
      } catch (error) {
        // Name only: messages from drivers can echo row data.
        console.error(`${job}: ${id} failed (${error instanceof Error ? error.name : "unknown"})`);
        await onError?.(id).catch(() => undefined);
      }
    }
  };
  await Promise.all(Array.from({ length: 5 }, lane));
  return ids.length;
}

/** Worker job: every mailbox that is not paused. */
export async function checkAllMailboxes(tester: Tester = testConnection) {
  const rows = await db.select({ id: mailbox.id }).from(mailbox).where(eq(mailbox.paused, false));
  return forEachLimited(
    "mailbox-health",
    rows.map((r) => r.id),
    (id) => checkMailbox(id, tester),
    (id) => db.update(mailbox).set({ status: "connection_failed", statusDetail: null, checkedAt: new Date() }).where(eq(mailbox.id, id)),
  );
}

export async function setMailboxPaused(id: string, paused: boolean): Promise<Result> {
  const [updated] = await db.update(mailbox).set({ paused, updatedAt: new Date() }).where(eq(mailbox.id, id)).returning({ id: mailbox.id });
  return updated ? { ok: true } : { ok: false, error: "not_found" };
}

export async function deleteMailbox(id: string): Promise<Result> {
  const [deleted] = await db.delete(mailbox).where(eq(mailbox.id, id)).returning({ id: mailbox.id });
  return deleted ? { ok: true } : { ok: false, error: "not_found" };
}

/** Mailboxes that need a member's attention (broken and not paused). */
export async function attentionCount() {
  const [{ count }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(mailbox)
    .where(and(eq(mailbox.paused, false), ne(mailbox.status, "ok")));
  return count;
}

const publicColumns = {
  id: mailbox.id,
  email: mailbox.email,
  displayName: mailbox.displayName,
  provider: mailbox.provider,
  smtpHost: mailbox.smtpHost,
  smtpPort: mailbox.smtpPort,
  imapHost: mailbox.imapHost,
  imapPort: mailbox.imapPort,
  username: mailbox.username,
  dailyLimit: mailbox.dailyLimit,
  minIntervalMinutes: mailbox.minIntervalMinutes,
  signature: mailbox.signature,
  paused: mailbox.paused,
  status: mailbox.status,
  statusDetail: mailbox.statusDetail,
  checkedAt: mailbox.checkedAt,
  domainId: mailbox.domainId,
  domain: sendingDomain.name,
  dnsCheck: sendingDomain.dnsCheck,
  createdBy: user.name,
};

/** Never selects the password column. */
export function listMailboxes() {
  return db
    .select(publicColumns)
    .from(mailbox)
    .innerJoin(sendingDomain, eq(sendingDomain.id, mailbox.domainId))
    .innerJoin(user, eq(user.id, mailbox.createdById))
    .orderBy(asc(mailbox.email));
}

export async function getMailbox(id: string) {
  const [row] = await db
    .select(publicColumns)
    .from(mailbox)
    .innerJoin(sendingDomain, eq(sendingDomain.id, mailbox.domainId))
    .innerJoin(user, eq(user.id, mailbox.createdById))
    .where(eq(mailbox.id, id));
  return row ?? null;
}

export async function getDomain(id: string) {
  const [row] = await db
    .select({
      id: sendingDomain.id,
      name: sendingDomain.name,
      dkimPublicKey: sendingDomain.dkimPublicKey,
      dmarcReportEmail: sendingDomain.dmarcReportEmail,
      dnsCheck: sendingDomain.dnsCheck,
      dnsCheckedAt: sendingDomain.dnsCheckedAt,
    })
    .from(sendingDomain)
    .where(eq(sendingDomain.id, id));
  if (!row) return null;
  const mailboxes = await db.select({ id: mailbox.id, email: mailbox.email, provider: mailbox.provider }).from(mailbox).where(eq(mailbox.domainId, id));
  return { ...row, mailboxes, provider: domainProvider(mailboxes) };
}

export function listDomains() {
  return db
    .select({ id: sendingDomain.id, name: sendingDomain.name, dnsCheck: sendingDomain.dnsCheck, dnsCheckedAt: sendingDomain.dnsCheckedAt })
    .from(sendingDomain)
    .orderBy(asc(sendingDomain.name));
}

const domainProvider = (mailboxes: { provider: Provider }[]): Provider => mailboxes.find((m) => m.provider !== "generic")?.provider ?? "generic";

/** Checks SPF, DKIM, DMARC and blocklists and stores the result. */
export async function checkDomain(id: string, dns?: Parameters<typeof checkDomainDns>[2]): Promise<Result> {
  const domain = await getDomain(id);
  if (!domain) return { ok: false, error: "not_found" };
  const result = await checkDomainDns(domain.name, { publicKey: domain.dkimPublicKey, provider: domain.provider, spamhausKey: (await secret("spamhaus")) || undefined }, dns);
  await db.update(sendingDomain).set({ dnsCheck: result, dnsCheckedAt: new Date() }).where(eq(sendingDomain.id, id));
  return { ok: true };
}

export async function checkAllDomains() {
  const rows = await db.select({ id: sendingDomain.id }).from(sendingDomain);
  return forEachLimited(
    "domain-dns",
    rows.map((r) => r.id),
    (id) => checkDomain(id),
  );
}

export async function setDmarcReportEmail(id: string, email: string | null): Promise<Result> {
  const [updated] = await db.update(sendingDomain).set({ dmarcReportEmail: email }).where(eq(sendingDomain.id, id)).returning({ id: sendingDomain.id });
  return updated ? { ok: true } : { ok: false, error: "not_found" };
}
