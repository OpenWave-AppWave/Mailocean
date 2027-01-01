import { randomUUID } from "node:crypto";
import { and, asc, eq, ilike, inArray, isNotNull, isNull, like, ne, not, or, type SQL, sql } from "drizzle-orm";
import { accountEvent, type AccountEventType, brand, brandSender, campaignContact, goneMessage, mailbox, mailboxSkipped, memberMessage, reply, sendingDomain, sentMessage, user } from "@/db/schema";
import { secret } from "@/lib/app-secrets";
import { atMoment, db, type Seen, type Tx } from "@/lib/db";
import { checkDomainDns, DKIM_SELECTOR, generateDkimKeyPair } from "@/lib/domain-auth";
import { type ConnectionResult, type Credentials, mapConnectionError, testConnection } from "@/lib/mail-connection";
import { credentialsOf, passwordAad } from "@/lib/mailbox-credentials";
import { JUNK_GONE, mailboxState, SENDER_REFUSED } from "@/lib/mailbox-state";
import { forgetAccessToken, oauthAad } from "@/lib/microsoft";
import { DAILY_CAP, type Discovery, discoverMailSettings, MICROSOFT_SERVERS, type MailServer, type Provider } from "@/lib/mail-discovery";
import { decryptSecret, encryptSecret } from "@/lib/secrets";
import { type Allowed, isUniqueViolation, normalizeEmail, type Result, type SignedIn, stillSignedIn } from "@/lib/team";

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

const dkimAad = (id: string) => `domain:${id}:dkim`;
const firstError = (result: ConnectionResult) => (result.smtp ? `smtp_${result.smtp}` : result.imap ? `imap_${result.imap}` : null);
const signInFailed = (code: string | null) => code === "wrong_password" || code === "oauth_expired";
const statusFor = (result: ConnectionResult) => (signInFailed(result.smtp) || signInFailed(result.imap) ? ("auth_failed" as const) : ("connection_failed" as const));

/** Mailbox, domain and key changes go to the team history (account_event) in the same transaction as the change. */
const audit = (tx: Tx, type: AccountEventType, actorId: string, detail: string) => tx.insert(accountEvent).values({ type, actorId, detail });

/** The sending domain for an address, created with a fresh DKIM key the first time. */
export async function domainFor(actorId: string, email: string) {
  const name = email.split("@")[1];
  const [existing] = await db.select({ id: sendingDomain.id }).from(sendingDomain).where(eq(sendingDomain.name, name));
  if (existing) return existing.id;
  const id = randomUUID();
  const { publicKey, privateKey } = generateDkimKeyPair();
  await db.transaction(async (tx) => {
    const [created] = await tx
      .insert(sendingDomain)
      .values({ id, name, dkimSelector: DKIM_SELECTOR, dkimPublicKey: publicKey, dkimPrivateKey: encryptSecret(privateKey, dkimAad(id)), createdById: actorId })
      .onConflictDoNothing()
      .returning({ id: sendingDomain.id });
    if (created) await audit(tx, "domain_added", actorId, name);
  });
  const [created] = await db.select({ id: sendingDomain.id }).from(sendingDomain).where(eq(sendingDomain.name, name));
  return created.id;
}

/** What stays when a mailbox is removed. */
const OWNED = [campaignContact, sentMessage, goneMessage, memberMessage, reply] as const;

/** The address had a mailbox here before: whoever connects it gets its conversations. */
class KnownAddress extends Error {}
/** A brand sends its newsletters or transactional mail from this domain: cold mail would lower their delivery. */
class BrandDomain extends Error {}

/**
 * Tests SMTP and IMAP with the given password and stores the mailbox only when both logins work. One that was here before
 * needs `allowed`, the member's own password (K48): any server accepts any password, so the login proves nothing. At
 * Microsoft it does: the servers are fixed and the address is the account's.
 */
export async function connectMailbox(
  by: SignedIn,
  input: ({ email: string; provider: Exclude<Provider, "microsoft">; password: string } | { email: string; provider: "microsoft"; refreshToken: string; accessToken: string }) & MailboxSettings,
  tester: Tester = testConnection,
  allowed?: Allowed,
): Promise<Result<{ id: string; domainId: string }>> {
  const email = normalizeEmail(input.email);
  const [existing] = await db.select({ id: mailbox.id }).from(mailbox).where(eq(mailbox.email, email));
  if (existing) return { ok: false, error: "already_connected" };
  const oauth = input.provider === "microsoft" ? input : null;
  const tested = await tester(input.smtp, input.imap, oauth ? { username: input.username, accessToken: oauth.accessToken } : { username: input.username, password: (input as { password: string }).password });
  const error = firstError(tested);
  if (error) return { ok: false, error };

  const domainId = await domainFor(by.id, email);
  const id = randomUUID();
  try {
    const stored = await db.transaction(async (tx) => {
      if (!(await (allowed?.(tx) ?? stillSignedIn(tx, by.id, by.sessionId)))) return false;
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
        password: oauth ? null : encryptSecret((input as { password: string }).password, passwordAad(id)),
        oauthRefreshToken: oauth ? encryptSecret(oauth.refreshToken, oauthAad(id)) : null,
        dailyLimit: input.dailyLimit,
        minIntervalMinutes: input.minIntervalMinutes,
        signature: input.signature,
        status: "ok",
        checkedAt: new Date(),
        createdById: by.id,
      });
      // After the insert, which holds the domain: a brand's sender saved at this moment waits for us, or is seen here.
      if ((await tx.select({ id: brandSender.id }).from(brandSender).where(eq(brandSender.domainId, domainId)).limit(1)).length) throw new BrandDomain();
      // Removed before and connected again: what it sent, and the answers it had, are its own.
      let returned = 0;
      for (const table of OWNED) returned += (await tx.update(table).set({ mailboxId: id, mailboxEmail: null }).where(and(eq(table.mailboxEmail, email), isNull(table.mailboxId)))).rowCount ?? 0;
      if (returned && !oauth && !allowed) throw new KnownAddress();
      // An answer without a Message-ID is known by the mailbox and its number there. A made-up one that would clash is no reason to refuse the mailbox.
      const renamed = sql`regexp_replace(${reply.messageId}, '@imap\\.[0-9a-f-]{36}>$', ${`@imap.${id}>`})`;
      await tx
        .transaction((inner) => inner.update(reply).set({ messageId: renamed }).where(and(eq(reply.mailboxId, id), like(reply.messageId, "%@imap.%"))))
        .catch((error: unknown) => {
          if (!isUniqueViolation(error)) throw error;
        });
      await audit(tx, "mailbox_added", by.id, email);
      return true;
    });
    if (!stored) return { ok: false, error: "unauthorized" };
  } catch (cause) {
    if (cause instanceof KnownAddress) return { ok: false, error: "known_address" };
    if (cause instanceof BrandDomain) return { ok: false, error: "brand_domain" };
    if (isUniqueViolation(cause)) return { ok: false, error: "already_connected" };
    throw cause;
  }
  return { ok: true, id, domainId };
}

const HOSTNAME = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;

export type NewMailbox = Omit<MailboxSettings, "smtp" | "imap"> & { email: string; password: string; smtp?: MailServer; imap?: MailServer };

export type FoundServers = { smtp: MailServer; imap: MailServer };

/**
 * Adds one mailbox, from the form or a bulk import: the provider (and the Microsoft refusal) comes from discovery,
 * missing servers too (those only named in DNS come back to be confirmed); the daily limit must fit the provider; both logins are tested before anything is stored.
 * The domain's DNS is checked unless that happened in the last 10 minutes (a bulk import shares domains).
 */
// A bulk import adds many mailboxes of one domain: its DNS answer is looked up once per 10 minutes.
const discoveries = new Map<string, { at: number; result: Promise<Discovery> }>();
function discoverOnce(email: string) {
  const domain = email.split("@")[1] ?? "";
  const hit = discoveries.get(domain);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.result;
  if (discoveries.size > 1000) discoveries.clear();
  const result = discoverMailSettings(email);
  discoveries.set(domain, { at: Date.now(), result });
  // Only real answers are kept: "nothing found" may be a DNS timeout and must not stick for the whole import.
  result.then(
    (d) => d.kind === "settings" && d.source === "manual" && discoveries.delete(domain),
    () => discoveries.delete(domain),
  );
  return result;
}

export async function addMailbox(
  by: SignedIn,
  input: NewMailbox,
  deps: { discover?: typeof discoverMailSettings; tester?: Tester; checkDns?: (domainId: string) => Promise<unknown>; allowed?: Allowed } = {},
): Promise<{ ok: true; id: string; domainId: string } | { ok: false; error: string; servers?: FoundServers }> {
  const discovery = await (deps.discover ?? discoverOnce)(input.email);
  // Microsoft 365 signs in with OAuth only: the member connects it with "Connect with Microsoft".
  if (discovery.kind === "microsoft") return { ok: false, error: "microsoft_signin" };
  if (input.dailyLimit > DAILY_CAP[discovery.provider]) return { ok: false, error: "limit_too_high" };
  const smtp = input.smtp ?? discovery.smtp;
  const imap = input.imap ?? discovery.imap;
  // Discovered names come from DNS the domain owner controls: the same shape check as typed ones.
  if (!smtp || !imap || !HOSTNAME.test(smtp.host) || !HOSTNAME.test(imap.host)) return { ok: false, error: "servers_unknown" };
  if (discovery.provider === "microsoft") return { ok: false, error: "microsoft_signin" };
  // Any server can be named in the DNS of a domain: the password goes there once the member has seen the names.
  if (discovery.source === "srv" && !(input.smtp && input.imap)) return { ok: false, error: "confirm_servers", servers: { smtp, imap } };
  const result = await connectMailbox(by, { ...input, smtp, imap, provider: discovery.provider }, deps.tester, deps.allowed);
  if (result.ok) await checkDomainSoon(result.domainId, deps.checkDns);
  return result;
}

const checkingDomains = new Set<string>();

/**
 * Starts a domain's DNS check unless one ran in the last 10 minutes or is running (a bulk import shares domains).
 * The member does not wait for it: DNS trouble never undoes a connected mailbox, the domain page shows the result.
 */
export async function checkDomainSoon(domainId: string, checkDns: (domainId: string) => Promise<unknown> = checkDomain) {
  if (checkingDomains.has(domainId)) return;
  checkingDomains.add(domainId);
  const [domain] = await db.select({ checkedAt: sendingDomain.dnsCheckedAt }).from(sendingDomain).where(eq(sendingDomain.id, domainId));
  if (domain?.checkedAt && Date.now() - domain.checkedAt.getTime() <= 10 * 60_000) {
    checkingDomains.delete(domainId);
    return;
  }
  void checkDns(domainId)
    .catch(() => undefined)
    .finally(() => checkingDomains.delete(domainId));
}

/** Adds a Microsoft 365 / Outlook.com mailbox after "Connect with Microsoft": fixed servers, OAuth sign-in tested. */
export async function addMicrosoftMailbox(
  by: SignedIn,
  input: Omit<MailboxSettings, "smtp" | "imap" | "username"> & { email: string; refreshToken: string; accessToken: string },
  deps: { tester?: Tester; checkDns?: (domainId: string) => Promise<unknown> } = {},
): Promise<Result<{ id: string; domainId: string }>> {
  if (input.dailyLimit > DAILY_CAP.microsoft) return { ok: false, error: "limit_too_high" };
  const result = await connectMailbox(by, { ...input, ...MICROSOFT_SERVERS, username: normalizeEmail(input.email), provider: "microsoft" }, deps.tester);
  if (result.ok) await checkDomainSoon(result.domainId, deps.checkDns);
  return result;
}

/**
 * Updates settings; connection fields or a new password are re-tested before they are saved. Another server or login gets
 * every campaign and answer from then on, so it needs `allowed`: the member's own password (K48).
 */
export async function updateMailbox(
  by: SignedIn,
  id: string,
  input: MailboxSettings & { password: string | null },
  tester: Tester = testConnection,
  allowed?: Allowed,
): Promise<Result> {
  const [current] = await db.select().from(mailbox).where(eq(mailbox.id, id));
  if (!current) return { ok: false, error: "not_found" };
  // Microsoft 365 servers and login are fixed; only "Connect with Microsoft" changes how it signs in.
  if (current.provider === "microsoft") {
    input = { ...input, smtp: { host: current.smtpHost, port: current.smtpPort }, imap: { host: current.imapHost, port: current.imapPort }, username: current.username, password: null };
  }
  const serverChanged =
    current.smtpHost !== input.smtp.host ||
    current.smtpPort !== input.smtp.port ||
    current.imapHost !== input.imap.host ||
    current.imapPort !== input.imap.port;
  // The stored password only ever goes to the servers it was saved for; a new server needs the password typed again.
  if (serverChanged && input.password === null) return { ok: false, error: "password_required" };
  if (!allowed && (serverChanged || current.username !== input.username)) return { ok: false, error: "own_password_required" };
  const connectionChanged = serverChanged || input.password !== null || current.username !== input.username;
  const password = connectionChanged ? (input.password ?? (current.password && decryptSecret(current.password, passwordAad(id)))) : null;
  if (connectionChanged) {
    if (!password) return { ok: false, error: "password_required" };
    const error = firstError(await tester(input.smtp, input.imap, { username: input.username, password }));
    if (error) return { ok: false, error };
  }
  const otherInbox = current.imapHost !== input.imap.host || current.imapPort !== input.imap.port || current.username !== input.username;
  const saved = await db.transaction(async (tx) => {
    if (!(await (allowed?.(tx) ?? stillSignedIn(tx, by.id, by.sessionId)))) return false;
    await tx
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
        ...(password && { password: encryptSecret(password, passwordAad(id)), ...mailboxState("ok", null) }),
        // Another login may not receive this address: warm-up must prove it again (feature 009).
        // A probe already running proved the old login: drop a queued start too.
        ...(connectionChanged && { warmupEnabled: false, warmupRequestedAt: null, warmupCheckingAt: null }),
        // Another IMAP account or server: its UIDs mean nothing for the old cursor.
        ...(otherInbox && { imapUidValidity: null, imapLastUid: null, repliesFailures: 0, repliesReadAt: null, junkUidValidity: null, junkLastUid: null, junkFailedSince: null }),
      })
      .where(eq(mailbox.id, id));
    if (otherInbox) await tx.delete(mailboxSkipped).where(eq(mailboxSkipped.mailboxId, id));
    if (connectionChanged) await audit(tx, "mailbox_credentials_changed", by.id, current.email);
    return true;
  });
  return saved ? { ok: true } : { ok: false, error: "unauthorized" };
}

/** A new Microsoft sign-in for a stored mailbox (after "oauth_expired"): tested, then it replaces the old token. */
export async function reconnectMicrosoftMailbox(
  by: SignedIn,
  id: string,
  signedIn: { email: string; refreshToken: string; accessToken: string },
  tester: Tester = testConnection,
): Promise<Result> {
  const [current] = await db.select().from(mailbox).where(eq(mailbox.id, id));
  if (!current || current.provider !== "microsoft") return { ok: false, error: "not_found" };
  // The same account must sign in: another one would send as someone else.
  if (normalizeEmail(signedIn.email) !== current.email) return { ok: false, error: "microsoft_account_mismatch" };
  const error = firstError(await tester({ host: current.smtpHost, port: current.smtpPort }, { host: current.imapHost, port: current.imapPort }, { username: current.username, accessToken: signedIn.accessToken }));
  if (error) return { ok: false, error };
  const saved = await db.transaction(async (tx) => {
    if (!(await stillSignedIn(tx, by.id, by.sessionId))) return false;
    await tx
      .update(mailbox)
      .set({ oauthRefreshToken: encryptSecret(signedIn.refreshToken, oauthAad(id)), ...mailboxState("ok", null), updatedAt: new Date() })
      .where(eq(mailbox.id, id));
    await audit(tx, "mailbox_credentials_changed", by.id, current.email);
    return true;
  });
  if (!saved) return { ok: false, error: "unauthorized" };
  forgetAccessToken(id);
  return { ok: true };
}

/** Logs in with the stored password (or a Microsoft access token) and records the health status. */
export async function checkMailbox(id: string, tester: Tester = testConnection): Promise<Result<{ status: string; detail: string | null }>> {
  const [current] = await db.select().from(mailbox).where(eq(mailbox.id, id));
  if (!current) return { ok: false, error: "not_found" };
  let result: ConnectionResult;
  try {
    result = await tester({ host: current.smtpHost, port: current.smtpPort }, { host: current.imapHost, port: current.imapPort }, await credentialsOf(current));
  } catch (error) {
    // No credentials at all (a Microsoft sign-in that expired): both sides are down for the same reason.
    const code = mapConnectionError(error);
    result = { smtp: code, imap: code };
  }
  const detail = firstError(result);
  const status = detail ? statusFor(result) : "ok";
  // Not when something newer is known, such as another password a member saved meanwhile.
  const [saved] = await db.update(mailbox).set(mailboxState(status, detail)).where(and(eq(mailbox.id, id), atMoment(mailbox.checkedAt, current.checkedAt))).returning({ id: mailbox.id });
  if (saved && status === "ok" && current.status !== "ok") console.log(`mailbox-health: ${id} works again, did not since ${current.downSince?.toISOString() ?? "unknown"}`);
  if (saved) return { ok: true, status, detail };
  const [now] = await db.select({ status: mailbox.status, detail: mailbox.statusDetail }).from(mailbox).where(eq(mailbox.id, id));
  return now ? { ok: true, ...now } : { ok: false, error: "not_found" };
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
  await Promise.all(Array.from({ length: 10 }, lane));
  return ids.length;
}

/** Worker job: every mailbox that is not paused. */
export async function checkAllMailboxes(tester: Tester = testConnection) {
  return checkMailboxes((await db.select({ id: mailbox.id }).from(mailbox).where(eq(mailbox.paused, false))).map((r) => r.id), tester);
}

const RECHECK_MS = { first: 15 * 60_000, most: 60 * 60_000 };
/** Worker job between those: what does not work is tried after 15 minutes, then ever more rarely up to an hour, so that no server locks a wrong password out. Also a paused one: reminders may wait for its answers. */
export async function recheckMailboxes(tester: Tester = testConnection, now = new Date()) {
  const down = await db
    .select({ id: mailbox.id, checkedAt: mailbox.checkedAt, downSince: mailbox.downSince })
    .from(mailbox)
    .where(and(ne(mailbox.status, "ok"), sql`${mailbox.statusDetail} is distinct from ${SENDER_REFUSED}`));
  const due = down.filter(({ checkedAt, downSince }) => {
    if (!checkedAt || !downSince) return true;
    const wait = Math.min(RECHECK_MS.most, Math.max(RECHECK_MS.first, checkedAt.getTime() - downSince.getTime()));
    // The job comes every five minutes, a few seconds early or late.
    return now.getTime() - checkedAt.getTime() >= wait - 60_000;
  });
  return checkMailboxes(due.map((r) => r.id), tester);
}

/** One line for the log, null without mailboxes: how many, and the codes of those that failed. No addresses. */
async function checkMailboxes(ids: string[], tester: Tester) {
  const codes: Record<string, number> = {};
  const failed = (code: string) => void (codes[code] = (codes[code] ?? 0) + 1);
  await forEachLimited(
    "mailbox-health",
    ids,
    async (id) => {
      const result = await checkMailbox(id, tester);
      if (result.ok && result.detail) failed(result.detail);
    },
    async (id) => {
      failed("not_checked");
      await db.update(mailbox).set(mailboxState("connection_failed", null)).where(eq(mailbox.id, id));
    },
  );
  return ids.length ? [`checked ${ids.length}`, ...Object.entries(codes).map(([code, n]) => `${code} ${n}`)].join(", ") : null;
}

/** Returns how many. Also those paused already: the newest "stop" counts, so nobody resumes them from what they saw before. */
export const pauseMailboxes = (ids: string[]) =>
  db.transaction(async (tx) => {
    // In the order a resume takes them, so that the two never wait for each other.
    const found = await tx.select({ id: mailbox.id }).from(mailbox).where(inArray(mailbox.id, ids)).orderBy(mailbox.id).for("no key update");
    const now = new Date();
    if (found.length) await tx.update(mailbox).set({ paused: true, pausedAt: now, updatedAt: now }).where(inArray(mailbox.id, found.map((row) => row.id)));
    return found.length;
  });

/**
 * Resumes all of them or none: each only from the pause the member saw. Clears an automatic pause and restarts the sending
 * guard's count (feature 025).
 */
export const resumeMailboxes = (seen: Seen[]) =>
  db.transaction(async (tx): Promise<Result> => {
    const same = and(eq(mailbox.paused, true), or(...seen.map(({ id, at }) => and(eq(mailbox.id, id), atMoment(mailbox.pausedAt, at)))));
    const found = await tx.select({ id: mailbox.id }).from(mailbox).where(same).orderBy(mailbox.id).for("no key update");
    if (!found.length || found.length !== seen.length) return { ok: false, error: "changed_meanwhile" };
    await tx
      .update(mailbox)
      .set({ paused: false, pausedAt: null, autoPause: null, guardSince: sql`case when ${mailbox.autoPause} is null then ${mailbox.guardSince} else now() end`, updatedAt: new Date() })
      .where(inArray(mailbox.id, found.map((row) => row.id)));
    return { ok: true };
  });

export async function deleteMailbox(actorId: string, id: string): Promise<Result> {
  const deleted = await db.transaction(async (tx) => {
    const [box] = await tx.select({ email: mailbox.email }).from(mailbox).where(eq(mailbox.id, id)).for("update");
    if (box) for (const table of OWNED) await tx.update(table).set({ mailboxEmail: box.email }).where(eq(table.mailboxId, id));
    const [row] = await tx.delete(mailbox).where(eq(mailbox.id, id)).returning({ email: mailbox.email });
    if (row) await audit(tx, "mailbox_removed", actorId, row.email);
    return row;
  });
  return deleted ? { ok: true } : { ok: false, error: "not_found" };
}

/** Answers are read in a mailbox that sent campaign mail, and one that receives DMARC reports. */
export const readsReplies = sql<boolean>`(exists (select 1 from sent_message s where s.mailbox_id = "mailbox"."id") or exists (select 1 from gone_message g where g.mailbox_id = "mailbox"."id" and g.email_hash <> '') or exists (select 1 from sending_domain d where d.dmarc_report_email = "mailbox"."email"))`;
/**
 * Answers are not read: three polls in a row failed (one every 5 minutes: more than a server restarting), or none has
 * got there for an hour, as when the whole job fails.
 */
const repliesUnread = sql<boolean>`("mailbox"."replies_failures" >= 3 or ("mailbox"."status" = 'ok' and coalesce("mailbox"."replies_checked_at" < now() - interval '1 hour', true)
  and exists (select 1 from sent_message s where s.mailbox_id = "mailbox"."id" and s.sent_at < now() - interval '1 hour')))`;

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
  unread: repliesUnread,
  repliesCheckedAt: mailbox.repliesCheckedAt,
  checkedAt: mailbox.checkedAt,
  downSince: mailbox.downSince,
  upSince: mailbox.upSince,
  junkOpened: sql<boolean>`${mailbox.junkUidValidity} is not null`,
  junkGone: sql<boolean>`${mailbox.junkUidValidity} is not distinct from ${JUNK_GONE}`,
  junkFailedSince: mailbox.junkFailedSince,
  domainId: mailbox.domainId,
  domain: sendingDomain.name,
  dnsCheck: sendingDomain.dnsCheck,
  createdBy: user.name,
  warmupEnabled: mailbox.warmupEnabled,
  warmupRequestedAt: mailbox.warmupRequestedAt,
  warmupError: mailbox.warmupError,
  warmupStartedAt: mailbox.warmupStartedAt,
  autoPause: mailbox.autoPause,
};

export const MAILBOX_STATES = ["working", "broken", "paused"] as const;
export const WARMUP_STATES = ["on", "starting", "failed", "off"] as const;
export type MailboxFilters = {
  q?: string;
  state?: (typeof MAILBOX_STATES)[number];
  warmup?: (typeof WARMUP_STATES)[number];
  provider?: Provider;
  domainId?: string;
};

const STATE_WHERE: Record<(typeof MAILBOX_STATES)[number], SQL | undefined> = {
  working: and(eq(mailbox.paused, false), eq(mailbox.status, "ok"), not(repliesUnread)),
  broken: and(eq(mailbox.paused, false), or(ne(mailbox.status, "ok"), repliesUnread)),
  paused: eq(mailbox.paused, true),
};
const WARMUP_WHERE: Record<(typeof WARMUP_STATES)[number], SQL | undefined> = {
  on: eq(mailbox.warmupEnabled, true),
  starting: isNotNull(mailbox.warmupRequestedAt),
  failed: and(eq(mailbox.warmupEnabled, false), isNull(mailbox.warmupRequestedAt), isNotNull(mailbox.warmupError)),
  off: and(eq(mailbox.warmupEnabled, false), isNull(mailbox.warmupRequestedAt)),
};

/** The mailbox list with its filters (feature 022). Never selects the password column. */
export function listMailboxes(filters: MailboxFilters = {}) {
  const q = filters.q?.trim();
  const pattern = q ? `%${q.replace(/[\\%_]/g, "\\$&")}%` : undefined;
  return db
    .select(publicColumns)
    .from(mailbox)
    .innerJoin(sendingDomain, eq(sendingDomain.id, mailbox.domainId))
    .innerJoin(user, eq(user.id, mailbox.createdById))
    .where(
      and(
        pattern ? or(ilike(mailbox.email, pattern), ilike(mailbox.displayName, pattern)) : undefined,
        filters.state && STATE_WHERE[filters.state],
        filters.warmup && WARMUP_WHERE[filters.warmup],
        filters.provider && eq(mailbox.provider, filters.provider),
        filters.domainId ? eq(mailbox.domainId, filters.domainId) : undefined,
      ),
    )
    .orderBy(asc(mailbox.email));
}

/** Domains that have mailboxes, for the list's domain filter. */
export function mailboxDomains() {
  return db
    .selectDistinct({ id: sendingDomain.id, name: sendingDomain.name })
    .from(sendingDomain)
    .innerJoin(mailbox, eq(mailbox.domainId, sendingDomain.id))
    .orderBy(asc(sendingDomain.name));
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
  const senders = await db.select({ brandId: brandSender.brandId, brand: brand.name, email: brandSender.fromEmail }).from(brandSender).innerJoin(brand, eq(brand.id, brandSender.brandId)).where(eq(brandSender.domainId, id));
  return { ...row, mailboxes, senders, provider: domainProvider(mailboxes) };
}

export function listDomains() {
  return db
    .select({ id: sendingDomain.id, name: sendingDomain.name, dnsCheck: sendingDomain.dnsCheck, dnsCheckedAt: sendingDomain.dnsCheckedAt })
    .from(sendingDomain)
    .orderBy(asc(sendingDomain.name));
}

// Microsoft first: its DKIM and SPF setup replace ours for the whole domain.
const domainProvider = (mailboxes: { provider: Provider }[]): Provider =>
  mailboxes.find((m) => m.provider === "microsoft")?.provider ?? mailboxes.find((m) => m.provider !== "generic")?.provider ?? "generic";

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

export async function setDmarcReportEmail(actorId: string, id: string, email: string | null): Promise<Result> {
  const updated = await db.transaction(async (tx) => {
    const [row] = await tx.update(sendingDomain).set({ dmarcReportEmail: email }).where(eq(sendingDomain.id, id)).returning({ name: sendingDomain.name });
    if (row) await audit(tx, "dmarc_report_changed", actorId, row.name);
    return row;
  });
  return updated ? { ok: true } : { ok: false, error: "not_found" };
}
