import { randomUUID } from "node:crypto";
import { and, desc, eq, gt, isNull, lt } from "drizzle-orm";
import { accountEvent, type AccountEventType, appConnection, connectionCode, PEER_APPS, user } from "@/db/schema";
import { db, type Tx } from "@/lib/db";
import { createPairingCode, hashPairingCode } from "@/lib/ocean/api-key";
import { parseBaseUrl, type Peer, postEvent, postJson } from "@/lib/ocean/client";
import { buildEvent, CONNECTION_HEADER, CONTRACT_VERSION, errorBody, errorReply, type EventReply, isQuery, PAIR_PATH, pairReply, pairRequest, parseEvent } from "@/lib/ocean/contract";
import { classify } from "@/lib/ocean/delivery";
import { deliveryFrom, newSecret, readBody, verify } from "@/lib/ocean/signature";
import { decryptSecret, encryptSecret } from "@/lib/secrets";
import { actorIsActive, isUniqueViolation, type Result } from "@/lib/team";
import { client, OWN_URL, type PeerApp, TEST_HOSTS } from "./peer";

// Connections with ADTsunami and Hydrophone (contract §3). A member makes a code in one app and pastes it, with the
// address, in the other; the app that made the code calls the other one back before anything is trusted.

const CODE_MS = 15 * 60_000;
/** The other side calls us back while we wait, so it gets longer than an event. */
const PAIR_TIMEOUT_MS = 25_000;
const MAX_PAIR_BYTES = 4096;

const aad = (id: string, field: "secret_out" | "secret_in") => `app_connection:${id}:${field}`;
type Row = typeof appConnection.$inferSelect;
const audit = (on: Tx, type: AccountEventType, actorId: string | null, app: PeerApp, baseUrl?: string) => on.insert(accountEvent).values({ type, actorId, detail: baseUrl ? `${app} (${baseUrl})` : app });
const activeWith = async (app: PeerApp, on: Tx | typeof db = db) => (await on.select({ id: appConnection.id }).from(appConnection).where(and(eq(appConnection.app, app), eq(appConnection.state, "active"))))[0];
/** Who we sign as towards this connection. */
const peerOf = (row: Pick<Row, "id" | "baseUrl" | "secretOut">): Peer => ({ id: row.id, baseUrl: row.baseUrl, secret: decryptSecret(row.secretOut ?? "", aad(row.id, "secret_out")) });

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

/** A code for one app; an earlier unused one for it stops working. */
export async function createCode(memberId: string, app: PeerApp): Promise<Result<{ code: string; address: string; expiresAt: Date }>> {
  const { code, hash } = createPairingCode();
  const expiresAt = new Date(Date.now() + CODE_MS);
  return db.transaction(async (tx) => {
    if (!(await actorIsActive(tx, memberId))) return { ok: false, error: "unauthorized" };
    if (await activeWith(app, tx)) return { ok: false, error: "already_connected" };
    await tx.delete(connectionCode).where(and(eq(connectionCode.app, app), isNull(connectionCode.usedAt)));
    await tx.insert(connectionCode).values({ hash, app, createdById: memberId, expiresAt });
    await audit(tx, "connection_code_created", memberId, app);
    return { ok: true, code, address: OWN_URL, expiresAt };
  });
}

/** What the other app may say when it refuses to pair; anything else is `pairing_failed`. */
const PAIR_REFUSALS = ["invalid_code", "wrong_app", "version_mismatch", "already_connected", "verify_failed"] as const;

/** Connects with the app at `address` that made `code`. */
export async function connect(memberId: string, app: PeerApp, address: string, code: string): Promise<Result> {
  const baseUrl = parseBaseUrl(address, TEST_HOSTS);
  if (!baseUrl || baseUrl === OWN_URL) return { ok: false, error: "invalid_address" };
  if (await activeWith(app)) return { ok: false, error: "already_connected" };
  const [id, secret] = [randomUUID(), newSecret()];
  // Saved before the call: the other app calls back with this id, signed with this secret, while we wait.
  await db.insert(appConnection).values({ id, app, baseUrl, state: "pending", secretIn: encryptSecret(secret, aad(id, "secret_in")), createdById: memberId });
  const failed = async (error: string): Promise<Result> => {
    await db.delete(appConnection).where(and(eq(appConnection.id, id), eq(appConnection.state, "pending")));
    return { ok: false, error };
  };
  const answer = await postJson(client, baseUrl, PAIR_PATH, JSON.stringify({ code: code.trim(), connectionId: id, app: "mailocean", baseUrl: OWN_URL, secret, contractVersion: CONTRACT_VERSION }), { timeoutMs: PAIR_TIMEOUT_MS, maxBytes: MAX_PAIR_BYTES });
  if (!answer.ok) return failed(answer.error);
  if (answer.status !== 200) {
    const said = errorReply.safeParse(answer.body).data?.error.code;
    return failed(PAIR_REFUSALS.find((known) => known === said) ?? "pairing_failed");
  }
  const reply = pairReply.safeParse(answer.body);
  if (!reply.success) return failed("pairing_failed");
  if (reply.data.app !== app) return failed("wrong_app");
  if (reply.data.contractVersion !== CONTRACT_VERSION) return failed("version_mismatch");
  try {
    const opened = await db.transaction(async (tx) => {
      if (!(await actorIsActive(tx, memberId))) return false;
      const now = new Date();
      const [row] = await tx
        .update(appConnection)
        .set({ state: "active", secretOut: encryptSecret(reply.data.secret, aad(id, "secret_out")), activatedAt: now, lastSuccessAt: now })
        .where(and(eq(appConnection.id, id), eq(appConnection.state, "pending")))
        .returning({ id: appConnection.id });
      if (row) await audit(tx, "connection_opened", memberId, app, baseUrl);
      return Boolean(row);
    });
    return opened ? { ok: true } : failed("pairing_failed");
  } catch (error) {
    if (isUniqueViolation(error)) return failed("already_connected");
    throw error;
  }
}

/** Sends a question or a farewell that needs no retries; anything that must arrive goes through the outbox. */
async function ask(peer: Peer, type: "connection.verify" | "connection.closed") {
  const id = randomUUID();
  const event = buildEvent({ id, type, origin: "mailocean", actor: null, occurredAt: new Date(), data: {} });
  if (!event.ok) throw new Error(`${type} does not fit the contract`);
  return classify(type, await postEvent(client, peer, id, event.body));
}

/** Whether the other app answers now; the card keeps the result. */
export async function testConnection(id: string): Promise<Result> {
  const [row] = await db.select().from(appConnection).where(and(eq(appConnection.id, id), eq(appConnection.state, "active")));
  if (!row) return { ok: false, error: "not_found" };
  const outcome = await ask(peerOf(row), "connection.verify");
  if (outcome.kind === "closed") {
    await close(row.id, null);
    return { ok: false, error: "closed_there" };
  }
  const right = outcome.kind === "delivered" && "app" in outcome.result && outcome.result.app === row.app;
  const code = right ? null : outcome.kind === "delivered" ? "wrong_app" : outcome.code;
  await db.update(appConnection).set(code ? { lastError: code, lastErrorAt: new Date() } : { lastSuccessAt: new Date(), lastError: null, lastErrorAt: null }).where(eq(appConnection.id, id));
  return code ? { ok: false, error: code } : { ok: true };
}

/** Ends a connection and forgets its secrets. Gives back how to say goodbye, or null when it was not active. */
async function close(id: string, actorId: string | null): Promise<Peer | null> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(appConnection).where(and(eq(appConnection.id, id), eq(appConnection.state, "active"))).for("update");
    if (!row) return null;
    await tx.update(appConnection).set({ state: "closed", secretIn: null, secretOut: null, closedAt: new Date() }).where(eq(appConnection.id, id));
    await audit(tx, "connection_closed", actorId, row.app, row.baseUrl);
    return peerOf(row);
  });
}

/** Closed here at once. When the other app cannot be told now, it learns from our answer (410) to whatever it sends. */
export async function disconnect(memberId: string, id: string): Promise<Result<{ told: boolean }>> {
  const peer = await close(id, memberId);
  if (!peer) return { ok: false, error: "not_found" };
  const outcome = await ask(peer, "connection.closed");
  return { ok: true, told: outcome.kind === "delivered" || outcome.kind === "closed" };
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
  const { connectionId, app, secret, contractVersion } = input.data;
  // Used up first, whatever comes next: a code is good for one attempt.
  const [code] = await db
    .update(connectionCode)
    .set({ usedAt: new Date() })
    .where(and(eq(connectionCode.hash, hashPairingCode(input.data.code)), isNull(connectionCode.usedAt), gt(connectionCode.expiresAt, new Date())))
    .returning({ app: connectionCode.app, memberId: connectionCode.createdById });
  if (!code) return refuse(403, "invalid_code", "This code is wrong, used or expired");
  if (code.app !== app) return refuse(409, "wrong_app", "This code was made for another app");
  if (contractVersion !== CONTRACT_VERSION) return refuse(409, "version_mismatch", "The apps speak different versions");
  const baseUrl = parseBaseUrl(input.data.baseUrl, TEST_HOSTS);
  if (!baseUrl || baseUrl === OWN_URL) return refuse(400, "invalid", "The address is not one of an app");
  if (await activeWith(code.app)) return refuse(409, "already_connected", "Already connected with such an app");
  const check = await ask({ id: connectionId, baseUrl, secret }, "connection.verify");
  if (check.kind !== "delivered" || !("app" in check.result) || check.result.app !== app) return refuse(409, "verify_failed", "The app did not answer at its address");
  const ours = newSecret();
  try {
    const opened = await db.transaction(async (tx) => {
      if (!(await actorIsActive(tx, code.memberId))) return false;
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
      await audit(tx, "connection_opened", code.memberId, code.app, baseUrl);
      return true;
    });
    if (!opened) return refuse(403, "invalid_code", "This code is wrong, used or expired");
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
  if (row?.state === "closed") return refuse(410, "closed", "This connection was closed");
  const delivery = deliveryFrom(request.headers, bytes);
  if (!row?.secretIn || !verify(delivery, decryptSecret(row.secretIn, aad(row.id, "secret_in")))) return refuse(401, "unauthorized", "The signature does not match");
  const parsed = parseEvent(parseJson(bytes));
  if (!parsed.ok) return parsed.error === "unknown_type" && row.state === "active" ? reply("ignored") : refuse(400, "invalid", "The event does not fit the contract");
  const { type, event } = parsed;
  if (event.id !== delivery.id || event.origin !== row.app) return refuse(400, "invalid", "The event does not fit its signature");
  if (type === "connection.verify") return reply("applied", { app: "mailocean", contractVersion: CONTRACT_VERSION });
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
