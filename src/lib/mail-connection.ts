import { isIP } from "node:net";
import { ImapFlow } from "imapflow";
import nodemailer from "nodemailer";
import SMTPConnection from "nodemailer/lib/smtp-connection";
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
  | "connection_failed";

export type Credentials = { username: string; password: string };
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
      connection.login({ user: credentials.username, pass: credentials.password }, (loginError) => (loginError ? reject(loginError) : resolve()));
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
    auth: { user: credentials.username, pass: credentials.password },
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
    auth: { user: credentials.username, pass: credentials.password },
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

export async function testConnection(smtp: MailServer, imap: MailServer, credentials: Credentials): Promise<ConnectionResult> {
  const [smtpError, imapError] = await Promise.all([testSmtp(smtp, credentials), testImap(imap, credentials)]);
  return { smtp: smtpError, imap: imapError };
}
