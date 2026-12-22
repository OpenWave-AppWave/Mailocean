import { randomUUID } from "node:crypto";
import { and, desc, eq, gt, inArray, isNull, lt, sql } from "drizzle-orm";
import { accountEvent, type AccountEventType, appConnection, connectionCode, type ConnectionSettings, externalRef, oceanOutbox, PEER_APPS, user } from "@/db/schema";
import { db, type Tx } from "@/lib/db";
import { createPairingCode, hashPairingCode } from "@/lib/ocean/api-key";
import { parseBaseUrl, type Peer, postEvent, postJson } from "@/lib/ocean/client";
import { buildEvent, CONNECTION_HEADER, CONTRACT_VERSION, errorBody, errorReply, type EventData, type EventReply, type EventType, isQuery, PAIR_PATH, pairReply, pairRequest, parseEvent, REJECTIONS, sameOrigin } from "@/lib/ocean/contract";
import { classify, type Outcome } from "@/lib/ocean/delivery";
import { deliveryFrom, newSecret, readBody, verify } from "@/lib/ocean/signature";
import { decryptSecret, encryptSecret } from "@/lib/secrets";
import { actorIsActive, isUniqueViolation, type Result } from "@/lib/team";
import { stillSignedIn } from "./keys";
import { client, OWN_URL, type PeerApp } from "./peer";

// Connections with ADTsunami and Hydrophone (contract §3). A member makes a code in one app and pastes it, with the
// address, in the other; the app that made the code calls the other one back before anything is trusted.

const CODE_MS = 15 * 60_000;
/** The other side calls us back while we wait, so it gets longer than an event. */
const PAIR_TIMEOUT_MS = 25_000;
const MAX_PAIR_BYTES = 4096;
/** Longer than we wait for the other app: a pending connection younger than this is a pairing under way. */
const PENDING_MS = 60_000;
const underWay = (app: PeerApp) => and(eq(appConnection.app, app), eq(appConnection.state, "pending"), gt(appConnection.createdAt, new Date(Date.now() - PENDING_MS)));
const pairingWith = async (tx: Tx, app: PeerApp) => (await tx.select({ id: appConnection.id }).from(appConnection).where(underWay(app))).length > 0;
/** One step of a pairing per app at a time, whichever side began it. */
const lockApp = (tx: Tx, app: PeerApp) => tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`ocean_pairing:${app}`}))`);

const aad = (id: string, field: "secret_out" | "secret_in") => `app_connection:${id}:${field}`;
type Row = typeof appConnection.$inferSelect;
const audit = (on: Tx, type: AccountEventType, actorId: string | null, app: PeerApp, baseUrl?: string) => on.insert(accountEvent).values({ type, actorId, detail: baseUrl ? `${app} (${baseUrl})` : app });
const activeWith = async (app: PeerApp, on: Tx) => (await on.select({ id: appConnection.id }).from(appConnection).where(and(eq(appConnection.app, app), eq(appConnection.state, "active"))))[0];
/** Who we sign as towards this connection. */
export const peerOf = (row: Pick<Row, "id" | "baseUrl" | "secretOut">): Peer => ({ id: row.id, baseUrl: row.baseUrl, secret: decryptSecret(row.secretOut ?? "", aad(row.id, "secret_out")) });

/** The same app at the same address again: its links, and the traces of erased people, count for the new connection (K8). */
const takeOver = (tx: Tx, id: string, app: PeerApp, baseUrl: string) =>
  tx
    .update(externalRef)
    .set({ connectionId: id })
    .where(inArray(externalRef.connectionId, tx.select({ id: appConnection.id }).from(appConnection).where(and(eq(appConnection.app, app), eq(appConnection.baseUrl, baseUrl), eq(appConnection.state, "closed")))));

// ---- For members

export type ConnectionRow = { id: string; app: PeerApp; baseUrl: string; since: Date | null; by: string | null; lastSuccessAt: Date | null; lastError: string | null; lastErrorAt: Date | null };
export async function listConnections(): Promise<ConnectionRow[]> {
  return db
    .select({ id: appConnection.id, app: appConnection.app, baseUrl: appConnection.baseUrl, since: appConnection.activatedAt, by: user.name, lastSuccessAt: appConnection.lastSuccessAt, lastError: appConnection.lastError, lastErrorAt: appConnection.lastErrorAt })
    .from(appConnection)
    .leftJoin(user, eq(user.id, appConnection.createdById))
    .where(eq(appConnection.state, "active"))
    .orderBy(desc(appConnection.activatedAt));
}

/** A code for the app at `address` and no other; an earlier unused one for that app stops working. */
export async function createCode(memberId: string, sessionId: string, app: PeerApp, address: string): Promise<Result<{ code: string; address: string; peer: string; expiresAt: Date }>> {
  const baseUrl = parseBaseUrl(address, client.testHosts);
  if (!baseUrl || baseUrl === OWN_URL) return { ok: false, error: "invalid_address" };
  const { code, hash } = createPairingCode();
  const expiresAt = new Date(Date.now() + CODE_MS);
  return db.transaction(async (tx) => {
    await lockApp(tx, app);
    if (!(await stillSignedIn(tx, memberId, sessionId))) return { ok: false, error: "session_ended" };
    if (await activeWith(app, tx)) return { ok: false, error: "already_connected" };
    await tx.delete(connectionCode).where(eq(connectionCode.app, app));
    await tx.insert(connectionCode).values({ hash, app, baseUrl, createdById: memberId, expiresAt });
    await audit(tx, "connection_code_created", memberId, app, baseUrl);
    return { ok: true, code, address: OWN_URL, peer: baseUrl, expiresAt };
  });
}

/** What the other app may say when it refuses to pair; its other words are not shown. */
const PAIR_REFUSALS = ["code_invalid", "wrong_app", "version_mismatch", "invalid_address", "verify_failed", "already_connected", "busy", "wrong_address"] as const;

/** Connects with the app at `address` that made `code`. */
export async function connect(memberId: string, sessionId: string, app: PeerApp, address: string, code: string): Promise<Result> {
  const baseUrl = parseBaseUrl(address, client.testHosts);
  if (!baseUrl || baseUrl === OWN_URL) return { ok: false, error: "invalid_address" };
  const [id, secret] = [randomUUID(), newSecret()];
  // Saved before the call: the other app calls back with this id, signed with this secret, while we wait.
  const waiting = await db.transaction(async (tx): Promise<Result> => {
    await lockApp(tx, app);
    if (!(await stillSignedIn(tx, memberId, sessionId))) return { ok: false, error: "session_ended" };
    if (await activeWith(app, tx)) return { ok: false, error: "already_connected" };
    if (await pairingWith(tx, app)) return { ok: false, error: "busy" };
    // The time from here, not the database's: it is compared with ours.
    await tx.insert(appConnection).values({ id, app, baseUrl, state: "pending", secretIn: encryptSecret(secret, aad(id, "secret_in")), createdById: memberId, createdAt: new Date() });
    return { ok: true };
  });
  if (!waiting.ok) return waiting;
  const failed = async (error: string): Promise<Result> => {
    await db.delete(appConnection).where(and(eq(appConnection.id, id), eq(appConnection.state, "pending")));
    return { ok: false, error };
  };
  const answer = await postJson(client, baseUrl, PAIR_PATH, JSON.stringify({ code: code.trim(), connectionId: id, app: "mailocean", baseUrl: OWN_URL, secret, contractVersion: CONTRACT_VERSION }), { timeoutMs: PAIR_TIMEOUT_MS, maxBytes: MAX_PAIR_BYTES });
  if (!answer.ok) return failed(answer.error);
  if (answer.status !== 200) {
    const said = errorReply.safeParse(answer.body).data?.error.code;
    return failed(PAIR_REFUSALS.find((known) => known === said) ?? (answer.status === 429 ? "rate_limited" : "pairing_failed"));
  }
  const reply = pairReply.safeParse(answer.body);
  if (!reply.success) return failed("pairing_failed");
  // From this answer on the other app counts us as connected: tell it, before anything else can fail, when we end up not being.
  const undo = async (error: string): Promise<Result> => {
    await ask({ id, baseUrl, secret: reply.data.secret }, "connection.closed", {}).catch(() => {});
    // Opened here after all, and only the word of it was lost.
    await close(id, null);
    return failed(error);
  };
  if (reply.data.app !== app) return undo("wrong_app");
  if (reply.data.contractVersion !== CONTRACT_VERSION) return undo("version_mismatch");
  try {
    const opened = await db.transaction(async (tx): Promise<Result> => {
      await lockApp(tx, app);
      // The session may have been ended by a password reset while the other app was answering.
      if (!(await stillSignedIn(tx, memberId, sessionId))) return { ok: false, error: "session_ended" };
      const now = new Date();
      const [row] = await tx
        .update(appConnection)
        .set({ state: "active", secretOut: encryptSecret(reply.data.secret, aad(id, "secret_out")), activatedAt: now, lastSuccessAt: now })
        .where(and(eq(appConnection.id, id), eq(appConnection.state, "pending")))
        .returning({ id: appConnection.id });
      if (!row) return { ok: false, error: "pairing_failed" };
      await takeOver(tx, id, app, baseUrl);
      // A code made here meanwhile would open another connection after this one is closed.
      await tx.delete(connectionCode).where(eq(connectionCode.app, app));
      await audit(tx, "connection_opened", memberId, app, baseUrl);
      return { ok: true };
    });
    return opened.ok ? opened : undo(opened.error);
  } catch (error) {
    return undo(isUniqueViolation(error) ? "already_connected" : "pairing_failed");
  }
}

/** Sends a question or a farewell that needs no retries; anything that must arrive goes through the outbox. */
export async function ask<T extends EventType>(peer: Peer, type: T, data: EventData<T>): Promise<Outcome<T>> {
  const id = randomUUID();
  const event = buildEvent({ id, type, origin: "mailocean", actor: null, occurredAt: new Date(), data });
  if (!event.ok) throw new Error(`${type} does not fit the contract`);
  return classify(type, await postEvent(client, peer, id, event.body));
}

// The other app's own words are neither kept nor shown.
const KNOWN: readonly string[] = [...REJECTIONS, "wrong_app", "address_not_allowed", "host_not_found", "connection_failed", "tls_error", "timeout", "too_large", "redirected", "invalid_address", "bad_reply", "unauthorized", "rate_limited", "internal"];
export const knownCode = (code: string) => (KNOWN.includes(code) || /^http_\d{3}$/.test(code) ? code : "bad_reply");

/** Notes on the card how the last exchange went, in words we know. Closes the connection when the other app did. */
export async function noteOutcome(id: string, outcome: Outcome<EventType>): Promise<string | null> {
  if (outcome.kind === "closed") {
    await close(id, null);
    return "closed_there";
  }
  const code = outcome.kind === "delivered" ? null : knownCode(outcome.code);
  // A refusal is an answer too: the connection works, the event was the trouble.
  const works = outcome.kind !== "retry";
  await db
    .update(appConnection)
    .set(works ? { lastSuccessAt: new Date(), lastError: null, lastErrorAt: null } : { lastError: code, lastErrorAt: new Date() })
    .where(and(eq(appConnection.id, id), eq(appConnection.state, "active")));
  return code;
}

/** The open connection with an app. */
export async function openConnection(app: PeerApp): Promise<Row | null> {
  const [row] = await db.select().from(appConnection).where(and(eq(appConnection.app, app), eq(appConnection.state, "active")));
  return row ?? null;
}

/** Whether the other app answers now; the card keeps the result. */
export async function testConnection(id: string): Promise<Result> {
  const [row] = await db.select().from(appConnection).where(and(eq(appConnection.id, id), eq(appConnection.state, "active")));
  if (!row) return { ok: false, error: "not_found" };
  const outcome = await ask(peerOf(row), "connection.verify", {});
  // Another app at that address answers well, but it is not the one we connected.
  const right = outcome.kind !== "delivered" || outcome.result.app === row.app;
  const code = await noteOutcome(id, right ? outcome : { kind: "retry", code: "wrong_app", retryAfterS: null });
  return code ? { ok: false, error: code } : { ok: true };
}

/** Ends a connection and forgets its secrets. Gives back whom to say goodbye to, when it was active. */
async function close(id: string, actorId: string | null): Promise<{ closed: boolean; peer: Peer | null }> {
  return db.transaction(async (tx) => {
    // Not `update`: that would hold up a link being stored for a delivered lead, which waits for us in turn.
    const [row] = await tx.select().from(appConnection).where(and(eq(appConnection.id, id), eq(appConnection.state, "active"))).for("no key update");
    if (!row) return { closed: false, peer: null };
    await tx.update(appConnection).set({ state: "closed", secretIn: null, secretOut: null, closedAt: new Date() }).where(eq(appConnection.id, id));
    // What still waited has nowhere to go; a new pairing does not send it either.
    await tx.update(oceanOutbox).set({ state: "dead", errorCode: "closed", finishedAt: new Date() }).where(and(eq(oceanOutbox.connectionId, id), eq(oceanOutbox.state, "pending")));
    await audit(tx, "connection_closed", actorId, row.app, row.baseUrl);
    try {
      return { closed: true, peer: peerOf(row) };
    } catch {
      // A secret nobody can read any more must not keep the connection open.
      return { closed: true, peer: null };
    }
  });
}

/** Closed here at once. When the other app cannot be told now, it learns from our answer (410) to whatever it sends. */
export async function disconnect(memberId: string, id: string): Promise<Result<{ told: boolean }>> {
  const { closed, peer } = await close(id, memberId);
  if (!closed) return { ok: false, error: "not_found" };
  if (!peer) return { ok: true, told: false };
  const outcome = await ask(peer, "connection.closed", {});
  return { ok: true, told: outcome.kind === "delivered" || outcome.kind === "closed" };
}

/** Where leads land in Hydrophone unless a member says otherwise. */
export async function setTarget(memberId: string, id: string, target: ConnectionSettings["target"]): Promise<Result> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(appConnection).where(and(eq(appConnection.id, id), eq(appConnection.state, "active"), eq(appConnection.app, "hydrophone"))).for("update");
    if (!row) return { ok: false, error: "not_found" };
    await tx.update(appConnection).set({ settings: { ...row.settings, target } }).where(eq(appConnection.id, id));
    await audit(tx, "connection_changed", memberId, row.app, row.baseUrl);
    return { ok: true };
  });
}

/** Daily: codes past their time, and connections whose pairing broke off. */
export async function purgePairing() {
  const hourAgo = new Date(Date.now() - 3_600_000);
  await db.delete(connectionCode).where(lt(connectionCode.expiresAt, hourAgo));
  await db.delete(appConnection).where(and(eq(appConnection.state, "pending"), lt(appConnection.createdAt, hourAgo)));
}

// ---- For the other app

const json = (status: number, body: unknown) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const refuse = (status: number, code: string, message: string) => json(status, errorBody(code, message));

/** `POST /api/v1/connections/pair`: the app a member pasted our code into. The caller limits the attempts. */
export async function handlePair(request: Request): Promise<Response> {
  const bytes = await readBody(request, MAX_PAIR_BYTES);
  if (!bytes) return refuse(413, "too_large", "The request is too large");
  const input = pairRequest.safeParse(parseJson(bytes));
  if (!input.success) return refuse(400, "invalid", "The request does not fit the contract");
  const { app, secret, contractVersion } = input.data;
  // As the database gives it back: the stored secrets are bound to it.
  const connectionId = input.data.connectionId.toLowerCase();
  const hash = hashPairingCode(input.data.code);
  // Used up first, whatever comes next: a code is good for one attempt.
  const [code] = await db
    .update(connectionCode)
    .set({ usedAt: new Date() })
    .where(and(eq(connectionCode.hash, hash), isNull(connectionCode.usedAt), gt(connectionCode.expiresAt, new Date())))
    .returning({ app: connectionCode.app, baseUrl: connectionCode.baseUrl, memberId: connectionCode.createdById });
  if (!code) return refuse(403, "code_invalid", "This code is wrong, used or expired");
  if (code.app !== app) return refuse(409, "wrong_app", "This code was made for another app");
  if (contractVersion !== CONTRACT_VERSION) return refuse(409, "version_mismatch", "The apps speak different versions");
  const baseUrl = parseBaseUrl(input.data.baseUrl, client.testHosts);
  if (!baseUrl || baseUrl === OWN_URL) return refuse(400, "invalid_address", "The address is not one of an app");
  // Before we call anyone back: another site got hold of the code (K32).
  if (baseUrl !== code.baseUrl) return refuse(403, "wrong_address", "This code was made for another address");
  const check = await ask({ id: connectionId, baseUrl, secret }, "connection.verify", {});
  if (check.kind !== "delivered" || check.result.app !== app) return refuse(409, "verify_failed", "The app did not answer at its address");
  // The member pasted our code somewhere else: a site in between would learn both secrets (K28).
  if (!sameOrigin(check.result.baseUrl, OWN_URL)) return refuse(403, "wrong_address", "The code was pasted with another address");
  const ours = newSecret();
  try {
    const refused = await db.transaction(async (tx) => {
      await lockApp(tx, code.app);
      // The member may have left, or a password reset taken the code back, while the other app was answering.
      const [mine] = (await actorIsActive(tx, code.memberId)) ? await tx.delete(connectionCode).where(eq(connectionCode.hash, hash)).returning({ hash: connectionCode.hash }) : [];
      if (!mine) return refuse(403, "code_invalid", "This code is wrong, used or expired");
      // We are pasting a code of that app at this moment: each side would end up with another connection.
      if (await pairingWith(tx, code.app)) return refuse(409, "busy", "A pairing with this app is under way");
      const now = new Date();
      await tx.insert(appConnection).values({
        id: connectionId,
        app: code.app,
        baseUrl,
        state: "active",
        secretOut: encryptSecret(secret, aad(connectionId, "secret_out")),
        secretIn: encryptSecret(ours, aad(connectionId, "secret_in")),
        createdById: code.memberId,
        activatedAt: now,
        lastSuccessAt: now,
      });
      await takeOver(tx, connectionId, code.app, baseUrl);
      await audit(tx, "connection_opened", code.memberId, code.app, baseUrl);
      return null;
    });
    if (refused) return refused;
  } catch (error) {
    if (isUniqueViolation(error)) return refuse(409, "already_connected", "Already connected with such an app");
    throw error;
  }
  return json(200, { app: "mailocean", secret: ours, contractVersion: CONTRACT_VERSION });
}

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const reply = (status: EventReply["status"], result: unknown = {}) => json(200, { status, result } satisfies EventReply);

/** `POST /api/v1/connections/events`: signed with the secret of the connection it names. */
export async function handleEvent(request: Request): Promise<Response> {
  const bytes = await readBody(request);
  if (!bytes) return refuse(413, "too_large", "The event is too large");
  const id = request.headers.get(CONNECTION_HEADER) ?? "";
  const [row] = UUID.test(id) ? await db.select().from(appConnection).where(eq(appConnection.id, id)) : [];
  // A pairing that broke off has nothing more to ask.
  const late = row?.state === "pending" && row.createdAt.getTime() < Date.now() - PENDING_MS;
  if (row?.state === "closed") return refuse(410, "closed", "This connection was closed");
  const delivery = deliveryFrom(request.headers, bytes);
  if (!row?.secretIn || late || !verify(delivery, decryptSecret(row.secretIn, aad(row.id, "secret_in")))) return refuse(401, "unauthorized", "The signature does not match");
  const parsed = parseEvent(parseJson(bytes));
  if (!parsed.ok) return parsed.error === "unknown_type" && row.state === "active" ? reply("ignored") : refuse(400, "invalid", "The event does not fit the contract");
  const { type, event } = parsed;
  if (event.id !== delivery.id || event.origin !== row.app) return refuse(400, "invalid", "The event does not fit its signature");
  if (type === "connection.verify") return reply("applied", { app: "mailocean", contractVersion: CONTRACT_VERSION, baseUrl: row.baseUrl });
  // Until the pairing is done the other app may only check that we are who it was told.
  if (row.state !== "active") return refuse(401, "unauthorized", "This connection is not open yet");
  if (type === "connection.closed") {
    await close(row.id, null);
    return reply("applied");
  }
  return refuse(422, "unsupported", isQuery(type) ? "This question is not answered here" : "This event is not accepted here");
}

function parseJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return null;
  }
}

export const isPeerApp = (value: unknown): value is PeerApp => PEER_APPS.some((app) => app === value);
