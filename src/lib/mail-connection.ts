import { isIP } from "node:net";
import { ImapFlow } from "imapflow";
import nodemailer from "nodemailer";
import SMTPConnection from "nodemailer/lib/smtp-connection";
import XOAuth2 from "nodemailer/lib/xoauth2";
import { allow, bounded, imapSession, LONG_HEAD_BYTES } from "@/lib/imap-session";
import type { MailServer } from "@/lib/mail-discovery";
import { assertMailPort, GuardError, isInsecureTestHost, resolvePublicHost, usesImplicitTls } from "@/lib/net-guard";

export type ConnectionError =
  | "wrong_password"
  | "host_not_found"
  | "connection_refused"
  | "tls_error"
  | "timeout"
  | "address_not_allowed"
  | "port_not_allowed"
  | "oauth_expired"
  | "connection_failed";

/** A password, or an OAuth access token (XOAUTH2, Microsoft 365). */
export type Credentials = { username: string; password: string } | { username: string; accessToken: string };
export type ConnectionResult = { smtp: ConnectionError | null; imap: ConnectionError | null };

const TIMEOUTS = { connectionTimeout: 15_000, greetingTimeout: 10_000, socketTimeout: 20_000 };
const DEADLINE_MS = 20_000;

/** Library timeouts only cover silence; a server that trickles bytes is cut off here, whatever stage it is in. */
export function withDeadline<T>(work: Promise<T>, ms: number, abort: () => void): Promise<T> {
  const { promise: expired, reject } = Promise.withResolvers<never>();
  const timer = setTimeout(() => {
    // Reject first: abort() can synchronously fail `work` with a less precise error.
    reject(Object.assign(new Error("deadline exceeded"), { code: "ETIMEDOUT" }));
    abort();
  }, ms);
  return Promise.race([work, expired]).finally(() => clearTimeout(timer));
}

/** Maps library errors to user-facing codes. Never log the raw error: it may echo server responses. */
export function mapConnectionError(error: unknown): ConnectionError {
  if (error instanceof GuardError) return error.code;
  const e = (error ?? {}) as { code?: string; originalCode?: string; authenticationFailed?: boolean; responseCode?: number; cause?: { code?: string } };
  // 4xx: the server cannot check logins now, so the password may be right.
  if (e.code === "EAUTH" && e.responseCode && e.responseCode < 500) return "connection_failed";
  if (e.authenticationFailed || e.code === "EAUTH") return "wrong_password";
  // The Microsoft refresh token no longer works (see microsoft.ts): a member must sign in again.
  if (e.code === "oauth_expired") return "oauth_expired";
  const code = e.originalCode ?? e.cause?.code ?? e.code ?? "";
  if (["ENOTFOUND", "EDNS", "EAI_AGAIN"].includes(code)) return "host_not_found";
  if (code === "ECONNREFUSED") return "connection_refused";
  if (/TIMEOUT|TIMEDOUT/i.test(code)) return "timeout";
  if (code === "ETLS" || /CERT|SSL|TLS|SELF_SIGNED|UNABLE_TO_VERIFY|HOSTNAME|ERR_TLS/i.test(code)) return "tls_error";
  return "connection_failed";
}

async function connectionTarget(kind: "smtp" | "imap", server: MailServer) {
  assertMailPort(kind, server.host, server.port);
  const address = await resolvePublicHost(server.host);
  const insecure = isInsecureTestHost(server.host);
  return {
    address,
    implicitTls: usesImplicitTls(kind, server.port),
    // Certificates are checked against the name the member entered, while the socket goes to the vetted address.
    servername: isIP(server.host) ? undefined : server.host,
    rejectUnauthorized: !insecure,
  };
}

export async function testSmtp(server: MailServer, credentials: Credentials): Promise<ConnectionError | null> {
  try {
    const target = await connectionTarget("smtp", server);
    // A bare connection (not a transport) so the deadline can destroy the socket in any SMTP stage.
    const connection = new SMTPConnection({
      host: target.address,
      port: server.port,
      secure: target.implicitTls,
      requireTLS: !target.implicitTls,
      tls: { servername: target.servername, rejectUnauthorized: target.rejectUnauthorized, minVersion: "TLSv1.2" },
      ...TIMEOUTS,
      // EHLO name; the default would reveal the container hostname.
      name: "mailocean",
      logger: false,
      debug: false,
    });
    connection.on("error", () => {});
    const { promise: session, resolve, reject } = Promise.withResolvers<void>();
    connection.once("error", reject);
    connection.once("end", () => reject(Object.assign(new Error("connection closed"), { code: "ECONNECTION" })));
    connection.connect((connectError) => {
      if (connectError) return reject(connectError);
      const login =
        "accessToken" in credentials
          ? { oauth2: new XOAuth2({ user: credentials.username, accessToken: credentials.accessToken }) }
          : { user: credentials.username, pass: credentials.password };
      connection.login(login, (loginError) => (loginError ? reject(loginError) : resolve()));
    });
    try {
      await withDeadline(session, DEADLINE_MS, () => connection.close());
    } finally {
      connection.close();
    }
    return null;
  } catch (error) {
    return mapConnectionError(error);
  }
}

/** An IMAP client through the guard; `verifyOnly` logs in and out without opening a mailbox. */
async function imapClient(server: MailServer, credentials: Credentials, verifyOnly: boolean) {
  const target = await connectionTarget("imap", server);
  const client = new ImapFlow({
    host: target.address,
    port: server.port,
    secure: target.implicitTls,
    doSTARTTLS: target.implicitTls ? undefined : true,
    servername: target.servername,
    tls: { rejectUnauthorized: target.rejectUnauthorized, minVersion: "TLSv1.2" },
    auth: "accessToken" in credentials ? { user: credentials.username, accessToken: credentials.accessToken } : { user: credentials.username, pass: credentials.password },
    verifyOnly,
    logger: false,
    disableAutoIdle: true,
    ...TIMEOUTS,
    // Bounds what a hostile server can make us buffer (imapflow GHSA-g78f mitigation).
    maxLineLength: 64 * 1024,
    maxResponseTokens: 10_000,
    maxLiteralSize: 8 * 1024 * 1024,
  });
  client.on("error", () => {});
  return bounded(client);
}

async function connectedClient(server: MailServer, credentials: Credentials) {
  const client = await imapClient(server, credentials, false);
  try {
    // Of its own: whoever waits for the connection cannot close it yet.
    await withDeadline(client.connect(), DEADLINE_MS, () => client.close());
    return client;
  } catch (error) {
    client.close();
    throw error;
  }
}

export async function testImap(server: MailServer, credentials: Credentials): Promise<ConnectionError | null> {
  try {
    const client = await imapClient(server, credentials, true);
    try {
      await withDeadline(client.connect(), DEADLINE_MS, () => client.close());
    } finally {
      client.close();
    }
    return null;
  } catch (error) {
    return mapConnectionError(error);
  }
}

export type Dkim = { domainName: string; keySelector: string; privateKey: string; /** Headers left out of the signature, "a:b". */ skipFields?: string };

/**
 * A one-off SMTP transport through the guard, optionally DKIM-signing everything it sends. `onHandedOver` is called when the
 * whole message went to the server: until then it cannot have been delivered.
 */
export async function createSmtpTransport(server: MailServer, credentials: Credentials, dkim?: Dkim, onHandedOver?: () => void) {
  const target = await connectionTarget("smtp", server);
  return nodemailer.createTransport({
    host: target.address,
    port: server.port,
    secure: target.implicitTls,
    requireTLS: !target.implicitTls,
    tls: { servername: target.servername, rejectUnauthorized: target.rejectUnauthorized, minVersion: "TLSv1.2" },
    auth: "accessToken" in credentials ? { type: "OAuth2" as const, user: credentials.username, accessToken: credentials.accessToken } : { user: credentials.username, pass: credentials.password },
    ...TIMEOUTS,
    name: "mailocean",
    // The library tells the end of the message only to its logger (`src/lib/smtp-outcome.test.ts` holds it to that).
    logger: (onHandedOver ? { info: (entry: { tnx?: string; outByteCount?: number }) => void (entry.tnx === "message" && entry.outByteCount !== undefined && onHandedOver()) } : false) as false,
    debug: false,
    dkim,
  });
}

const SENT_NAMES = ["Sent", "Sent Items", "Sent Messages", "Wysłane", "INBOX.Sent"];

/** Stores a copy in the mailbox's Sent folder. Returns false instead of throwing: the send already happened. */
export async function appendToSent(server: MailServer, credentials: Credentials, raw: Buffer): Promise<boolean> {
  try {
    const client = await imapClient(server, credentials, false);
    try {
      return await withDeadline(
        (async () => {
          await client.connect();
          allow(client);
          const folders = await client.list();
          const sent = folders.find((f) => f.specialUse === "\\Sent") ?? folders.find((f) => SENT_NAMES.includes(f.path));
          if (!sent) return false;
          await client.append(sent.path, raw, ["\\Seen"]);
          return true;
        })(),
        DEADLINE_MS,
        () => client.close(),
      );
    } finally {
      client.close();
    }
  } catch {
    return false;
  }
}

export type InboxCursor = { uidValidity: string | null; lastUid: number | null; since: Date };
export type InboxHeaders = { from: string; among?: string[]; subject: string; contentType: string; messageIds: string[] };
/** How many bytes of a message to download (0 = skip it). */
export type InboxFilter = (h: InboxHeaders) => number;
export type InboxHandlers = {
  /** Handles one downloaded message (`source` may be cut at the filter's limit). */
  message: (m: { uid: number; uidValidity: string; source: Buffer; receivedAt: Date | null; truncated: boolean }) => Promise<void>;
  /** Records a message that could not be read; the cursor then goes past it. */
  skipped: (uidValidity: string, uid: number, reason: string) => Promise<void>;
  /** Persists the cursor (null: nothing seen yet, so the next run looks from `since` again); called after each handled message and once at the end. */
  progress: (uidValidity: string, lastUid: number | null) => Promise<void>;
};

const POLL_DEADLINE_MS = 120_000;
const MAX_SCANNED = 2_000;
const SAVE_EVERY = 50;
const MAX_PICKED = 200;
const MAX_POLL_BYTES = 25 * 1024 * 1024;

/**
 * Walks new INBOX messages since the cursor: the head of each, the source only for those the filter wants, one at a time,
 * saving progress after each so a failure never loses or repeats finished work. A message that cannot be read while others
 * can is reported and passed over (`imap-session.ts`). A changed UIDVALIDITY (rebuilt folder) rescans from `since`.
 * Bounded by count, bytes and a deadline. False: there is more for the next run. Null: there is no such folder.
 */
export async function fetchInbox(server: MailServer, credentials: Credentials, cursor: InboxCursor, filter: InboxFilter, handlers: InboxHandlers, connect = () => connectedClient(server, credentials), folder: "inbox" | "junk" = "inbox") {
  let uidValidity = "";
  let [done, bytes] = [0, 0];
  const session = imapSession(connect, async (uid, reason) => {
    done = uid;
    if (reason === "header_too_long") bytes += LONG_HEAD_BYTES;
    await handlers.skipped(uidValidity, uid, reason);
    await handlers.progress(uidValidity, uid);
    // Spam is often the only message there, and one that cannot be read must not hold up everything.
  }, folder === "junk" ? "INBOX" : undefined);
  const read = async () => {
    await session.connect();
    const folders = folder === "junk" ? await session.client().list() : [];
    if (folder === "junk" && !folders.length) throw new Error("the list of folders was empty");
    const path = folder === "inbox" ? "INBOX" : junkFolder(folders)?.path;
    if (!path) return null;
    const box = await session.open(path, folder === "junk");
    // With the name: another folder may be the one for spam tomorrow, and its numbers mean something else.
    uidValidity = folder === "junk" ? `${box.uidValidity}:${path}` : String(box.uidValidity);
    const known = cursor.uidValidity === uidValidity ? cursor.lastUid : null;
    const found = await (known === null ? session.find(1, cursor.since) : session.find(known + 1));
    const uids = found.slice(0, MAX_SCANNED);
    // Only what was seen moves the cursor: an empty answer may also be a damaged one.
    if (!uids.length) {
      await handlers.progress(uidValidity, known);
      return true;
    }
    done = uids[0] - 1;
    let [picked, scanned] = [0, 0];
    for await (const { uid, receivedAt, from: sender, among, subject, contentType, mentions, bytes: size } of session.heads(uids)) {
      const limit = filter({ from: sender, among, subject, contentType, messageIds: mentions });
      if (bytes >= MAX_POLL_BYTES || (limit > 0 && ++picked > MAX_PICKED)) {
        await handlers.progress(uidValidity, done);
        return false;
      }
      bytes += size;
      if (limit > 0) {
        const source = await session.source(uid, limit);
        if (source) {
          bytes += source.length;
          await handlers.message({ uid, uidValidity, source, receivedAt, truncated: source.length >= limit });
        }
      }
      done = uid;
      // Also over mail nobody wants: a run that ends at the deadline must not start again from the same place.
      if (limit > 0 || ++scanned % SAVE_EVERY === 0) await handlers.progress(uidValidity, uid);
    }
    await handlers.progress(uidValidity, uids[uids.length - 1]);
    return uids.length === found.length;
  };
  try {
    return await withDeadline(read(), POLL_DEADLINE_MS, () => session.close());
  } finally {
    session.close();
  }
}

export type WarmupPlacement = "inbox" | "spam";
export const WARMUP_FOLDER = "MailOcean Warmup";
/** Servers name it in their own language, and most say which one it is. */
const junkFolder = (folders: { name: string; path: string; specialUse?: string }[]) => folders.find((f) => f.specialUse === "\\Junk") ?? folders.find((f) => JUNK_NAMES.test(f.name));
const JUNK_NAMES = /^(spam|junk|junk e-?mail|bulk mail|wiadomości-śmieci)$/i;
// Warm-up arrivals are checked within hours (missing after 6 h): two days back and the newest 500 cover them.
const RECENT_DAYS = 2;
const RECENT_LIMIT = 500;

/**
 * Finds our warm-up messages in INBOX and the junk folder by the Message-IDs of the newest
 * messages (header SEARCH is unreliable on some servers). A message in junk is moved to INBOX first (the "not
 * spam" signal); every found one is marked read and filed in the warm-up folder. Bounded to 50 ids, 5
 * matches per id and a deadline.
 */
export async function inspectWarmup(server: MailServer, credentials: Credentials, messageIds: string[], connect = () => connectedClient(server, credentials)): Promise<Map<string, WarmupPlacement>> {
  const found = new Map<string, WarmupPlacement>();
  const ids = messageIds.slice(0, 50);
  if (ids.length === 0) return found;
  // One that cannot be read is no warm-up message of ours.
  const session = imapSession(connect, async () => {});
  try {
    await withDeadline(
      (async () => {
        await session.connect();
        const folders = await session.client().list();
        // Compare the folder's own name, not the path: servers may nest everything under "INBOX.".
        const junk = junkFolder(folders);
        let filed: string | null = folders.find((f) => f.name === WARMUP_FOLDER)?.path ?? null;
        if (!filed) {
          try {
            filed = (await session.client().mailboxCreate(WARMUP_FOLDER)).path;
          } catch {
            // Some servers refuse top-level folders: the messages are still marked read, just not filed.
            filed = null;
          }
        }
        const wanted = new Set(ids);
        for (const [path, placement] of [...(junk ? [[junk.path, "spam"] as const] : []), ["INBOX", "inbox"] as const]) {
          await session.open(path);
          // Header SEARCH is unreliable (Dovecot with a full-text index, e.g. home.pl, finds nothing): read the
          // heads of the newest messages from the last days instead and compare Message-IDs here.
          const recent = (await session.find(1, new Date(Date.now() - RECENT_DAYS * 86_400_000))).slice(-RECENT_LIMIT);
          const matched: number[] = [];
          // At most five copies per id are touched: a sender who forges a known id cannot pull many mails out of spam.
          const perId = new Map<string, number>();
          for await (const { uid, messageId: id } of session.heads(recent)) {
            if (!id || !wanted.has(id) || (perId.get(id) ?? 0) >= 5) continue;
            perId.set(id, (perId.get(id) ?? 0) + 1);
            matched.push(uid);
            if (!found.has(id)) found.set(id, placement);
          }
          if (matched.length === 0) continue;
          const range = matched.join(",");
          await session.client().messageFlagsAdd(range, ["\\Seen"], { uid: true });
          if (placement === "spam") await session.client().messageMove(range, "INBOX", { uid: true });
          else if (filed) await session.client().messageMove(range, filed, { uid: true });
        }
      })(),
      POLL_DEADLINE_MS,
      () => session.close(),
    );
  } finally {
    session.close();
  }
  return found;
}

export async function testConnection(smtp: MailServer, imap: MailServer, credentials: Credentials): Promise<ConnectionResult> {
  const [smtpError, imapError] = await Promise.all([testSmtp(smtp, credentials), testImap(imap, credentials)]);
  return { smtp: smtpError, imap: imapError };
}
