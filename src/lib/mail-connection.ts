import { isIP } from "node:net";
import { ImapFlow } from "imapflow";
import nodemailer from "nodemailer";
import SMTPConnection from "nodemailer/lib/smtp-connection";
import XOAuth2 from "nodemailer/lib/xoauth2";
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
  const e = (error ?? {}) as { code?: string; originalCode?: string; authenticationFailed?: boolean; cause?: { code?: string } };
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
  });
  client.on("error", () => {});
  return client;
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

export type Dkim = { domainName: string; keySelector: string; privateKey: string };

/** A one-off SMTP transport through the guard, optionally DKIM-signing everything it sends. */
export async function createSmtpTransport(server: MailServer, credentials: Credentials, dkim?: Dkim) {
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
    logger: false,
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
export type InboxHeaders = { from: string; subject: string; messageIds: string[] };
/** How many bytes of a message to download (0 = skip it). */
export type InboxFilter = (h: InboxHeaders) => number;
export type InboxHandlers = {
  /** Handles one downloaded message (`source` may be cut at the filter's limit). */
  message: (m: { uid: number; uidValidity: string; source: Buffer; receivedAt: Date | null; truncated: boolean }) => Promise<void>;
  /** Persists the cursor; called after each handled message and once at the end. */
  progress: (uidValidity: string, lastUid: number) => Promise<void>;
};

const POLL_DEADLINE_MS = 120_000;
const MAX_SCANNED = 2_000;
const MAX_PICKED = 200;
const MAX_POLL_BYTES = 25 * 1024 * 1024;
const HEADER_FIELDS = ["in-reply-to", "references"];

/**
 * Walks new INBOX messages since the cursor: headers for each, the source only for those the filter wants,
 * one at a time, saving progress after each so a failure never loses or repeats finished work. A changed
 * UIDVALIDITY (rebuilt folder) rescans from `since`. Bounded by count, bytes and a deadline.
 */
export async function fetchInbox(server: MailServer, credentials: Credentials, cursor: InboxCursor, filter: InboxFilter, handlers: InboxHandlers) {
  const client = await imapClient(server, credentials, false);
  try {
    await withDeadline(
      (async () => {
        await client.connect();
        const lock = await client.getMailboxLock("INBOX");
        try {
          const box = client.mailbox;
          if (!box) throw new Error("no mailbox");
          const uidValidity = String(box.uidValidity);
          let from = cursor.uidValidity === uidValidity && cursor.lastUid !== null ? cursor.lastUid + 1 : null;
          if (from === null) {
            const found = (await client.search({ since: cursor.since }, { uid: true })) || [];
            if (found.length === 0) return handlers.progress(uidValidity, Math.max(0, Number(box.uidNext) - 1));
            from = found.reduce((a, b) => Math.min(a, b));
          }
          let scannedTo = from - 1;
          let scanned = 0;
          const picked: { uid: number; limit: number; receivedAt: Date | null }[] = [];
          for await (const m of client.fetch(`${from}:*`, { uid: true, envelope: true, internalDate: true, headers: HEADER_FIELDS }, { uid: true })) {
            // "N:*" also returns the newest message when N is past the end.
            if (m.uid < from) continue;
            if (++scanned > MAX_SCANNED || picked.length >= MAX_PICKED) break;
            scannedTo = Math.max(scannedTo, m.uid);
            const headerText = m.headers?.toString("utf8") ?? "";
            const ids = [m.envelope?.inReplyTo ?? "", headerText].join(" ").match(/<[^<>\s@\u0000-\u001f]{1,200}@[^<>\s\u0000-\u001f]{1,200}>/g) ?? [];
            const limit = filter({ from: (m.envelope?.from?.[0]?.address ?? "").toLowerCase(), subject: m.envelope?.subject ?? "", messageIds: ids });
            const date = m.internalDate ? new Date(m.internalDate) : null;
            if (limit > 0) picked.push({ uid: m.uid, limit, receivedAt: date && !Number.isNaN(date.getTime()) ? date : null });
          }
          let bytes = 0;
          for (const p of picked) {
            if (bytes >= MAX_POLL_BYTES) return handlers.progress(uidValidity, p.uid - 1);
            const one = await client.fetchOne(String(p.uid), { source: { start: 0, maxLength: p.limit } }, { uid: true });
            // The server's own size claims are not trusted: cut again here.
            const source = one && one.source ? one.source.subarray(0, p.limit) : Buffer.alloc(0);
            bytes += source.length;
            if (source.length) await handlers.message({ uid: p.uid, uidValidity, source, receivedAt: p.receivedAt, truncated: source.length >= p.limit });
            await handlers.progress(uidValidity, p.uid);
          }
          await handlers.progress(uidValidity, scannedTo);
        } finally {
          lock.release();
        }
      })(),
      POLL_DEADLINE_MS,
      () => client.close(),
    );
  } finally {
    client.close();
  }
}

export type WarmupPlacement = "inbox" | "spam";
export const WARMUP_FOLDER = "MailOcean Warmup";
const JUNK_NAMES = /^(spam|junk|junk e-?mail|bulk mail|wiadomości-śmieci)$/i;
// Warm-up arrivals are checked within hours (missing after 6 h): two days back and the newest 500 cover them.
const RECENT_DAYS = 2;
const RECENT_LIMIT = 500;

/**
 * Finds our warm-up messages in INBOX and the junk folder by the Message-IDs in the envelopes of the newest
 * messages (header SEARCH is unreliable on some servers). A message in junk is moved to INBOX first (the "not
 * spam" signal); every found one is marked read and filed in the warm-up folder. Bounded to 50 ids, 5
 * matches per id and a deadline.
 */
export async function inspectWarmup(server: MailServer, credentials: Credentials, messageIds: string[]): Promise<Map<string, WarmupPlacement>> {
  const found = new Map<string, WarmupPlacement>();
  const ids = messageIds.slice(0, 50);
  if (ids.length === 0) return found;
  const client = await imapClient(server, credentials, false);
  try {
    await withDeadline(
      (async () => {
        await client.connect();
        const folders = await client.list();
        // Compare the folder's own name, not the path: servers may nest everything under "INBOX.".
        const junk = folders.find((f) => f.specialUse === "\\Junk") ?? folders.find((f) => JUNK_NAMES.test(f.name));
        let filed: string | null = folders.find((f) => f.name === WARMUP_FOLDER)?.path ?? null;
        if (!filed) {
          try {
            filed = (await client.mailboxCreate(WARMUP_FOLDER)).path;
          } catch {
            // Some servers refuse top-level folders: the messages are still marked read, just not filed.
            filed = null;
          }
        }
        const wanted = new Set(ids);
        for (const [path, placement] of [...(junk ? [[junk.path, "spam"] as const] : []), ["INBOX", "inbox"] as const]) {
          const lock = await client.getMailboxLock(path);
          try {
            // Header SEARCH is unreliable (Dovecot with a full-text index, e.g. home.pl, finds nothing): read the
            // envelopes of the newest messages from the last days instead and compare Message-IDs here.
            const recent = ((await client.search({ since: new Date(Date.now() - RECENT_DAYS * 86_400_000) }, { uid: true })) || []).slice(-RECENT_LIMIT);
            const matched: number[] = [];
            // At most five copies per id are touched: a sender who forges a known id cannot pull many mails out of spam.
            const perId = new Map<string, number>();
            if (recent.length) {
              for await (const m of client.fetch(recent.join(","), { uid: true, envelope: true }, { uid: true })) {
                const id = m.envelope?.messageId;
                if (!id || !wanted.has(id) || (perId.get(id) ?? 0) >= 5) continue;
                perId.set(id, (perId.get(id) ?? 0) + 1);
                matched.push(m.uid);
                if (!found.has(id)) found.set(id, placement);
              }
            }
            if (matched.length === 0) continue;
            const range = matched.join(",");
            await client.messageFlagsAdd(range, ["\\Seen"], { uid: true });
            if (placement === "spam") await client.messageMove(range, "INBOX", { uid: true });
            else if (filed) await client.messageMove(range, filed, { uid: true });
          } finally {
            lock.release();
          }
        }
      })(),
      POLL_DEADLINE_MS,
      () => client.close(),
    );
  } finally {
    client.close();
  }
  return found;
}

export async function testConnection(smtp: MailServer, imap: MailServer, credentials: Credentials): Promise<ConnectionResult> {
  const [smtpError, imapError] = await Promise.all([testSmtp(smtp, credentials), testImap(imap, credentials)]);
  return { smtp: smtpError, imap: imapError };
}
