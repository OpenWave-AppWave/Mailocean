import { randomBytes, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { and, eq, like } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { accountEvent, appConnection, connectionCode, session } from "@/db/schema";
import { db } from "@/lib/db";
import { buildEvent, CONNECTION_HEADER, type EventType } from "@/lib/ocean/contract";
import { newSecret, signedHeaders, verify } from "@/lib/ocean/signature";
import { createMember, deactivateMember, setTemporaryPassword } from "@/lib/team";

// The other app is a small server here; only its exact host name may be private and use http.
vi.hoisted(() => {
  process.env.OCEAN_TEST_HOSTS = "127.0.0.1";
  process.env.OCEAN_TEST_BASE_URL = "http://mailocean:3000";
});
const { connect, createCode, disconnect, handlePair, listConnections, purgePairing, testConnection } = await import("./connections");
const { handleEvent } = await import("./events");

const tag = randomBytes(4).toString("hex");
let member = "";
let sessionId = "";
let server: Server;
let address = "";
type Call = { path: string; headers: Record<string, string>; body: string };
let calls: Call[] = [];
let answer: (call: Call) => { status: number; body?: unknown; headers?: Record<string, string> } | Promise<{ status: number; body?: unknown }>;

const join = async (name: string) => {
  const made = await createMember(`${name}.${tag}@db-test.example`, `Pair ${name}`, `pass-${randomBytes(12).toString("hex")}`);
  if (!made.ok) throw new Error(made.error);
  return made.userId;
};
const signIn = async (userId: string) => {
  const id = randomUUID();
  await db.insert(session).values({ id, token: randomUUID(), userId, expiresAt: new Date(Date.now() + 3_600_000), updatedAt: new Date() });
  return id;
};
const pairing = (body: object) => handlePair(new Request("http://localhost/api/v1/connections/pair", { method: "POST", body: JSON.stringify(body) }));
const event = async (peer: { id: string; secret: string }, type: EventType, data: object = {}, change: { secret?: string; now?: number; body?: string; origin?: "hydrophone" | "adtsunami" } = {}) => {
  const id = randomUUID();
  const built = buildEvent({ id, type, origin: change.origin ?? "hydrophone", actor: null, occurredAt: new Date(), data: data as never });
  if (!built.ok) throw new Error(built.error);
  const headers = { ...signedHeaders(change.secret ?? peer.secret, id, built.body, change.now), [CONNECTION_HEADER]: peer.id };
  const response = await handleEvent(new Request("http://localhost/api/v1/connections/events", { method: "POST", headers, body: change.body ?? built.body }));
  return { status: response.status, body: await response.json() };
};
/** Answers like Hydrophone, with the secret it was given or gave. */
const verified = (secret: () => string, app = "hydrophone", baseUrl: string | undefined = "http://mailocean:3000") => (call: Call) => {
  const signed = verify({ id: call.headers["webhook-id"], timestamp: call.headers["webhook-timestamp"], signature: call.headers["webhook-signature"], body: Buffer.from(call.body) }, secret());
  return signed ? { status: 200, body: { status: "applied", result: { app, contractVersion: 1, baseUrl } } } : { status: 401, body: {} };
};
/** Hydrophone pastes our code. */
const paired = async (change: object = {}) => {
  const made = await createCode(member, sessionId, "hydrophone", address);
  if (!made.ok) throw new Error(made.error);
  const [connectionId, secret] = [randomUUID(), newSecret()];
  answer = verified(() => secret);
  const response = await pairing({ code: made.code, connectionId, app: "hydrophone", baseUrl: address, secret, contractVersion: 1, ...change });
  return { status: response.status, body: await response.json(), id: connectionId, theirs: secret, code: made.code };
};

beforeAll(async () => {
  member = await join("anna");
  sessionId = await signIn(member);
  server = createServer((request, response) => {
    // The app only posts: something else on this machine looked at the port.
    if (request.method !== "POST") return void response.writeHead(404).end();
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", async () => {
      const call = { path: request.url ?? "", headers: request.headers as Record<string, string>, body };
      calls.push(call);
      const said = await answer(call);
      response.writeHead(said.status, { "content-type": "application/json", ...("headers" in said ? said.headers : {}) }).end(JSON.stringify(said.body ?? {}));
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

beforeEach(async () => {
  calls = [];
  await db.delete(appConnection);
  await db.delete(connectionCode);
});

afterAll(async () => {
  await db.delete(appConnection);
  await db.delete(connectionCode);
  server.close();
  await db.$client.end();
});

describe("our code, pasted in the other app", () => {
  it("opens the connection after a signed call back, once", async () => {
    const { status, body, id, theirs, code } = await paired();
    expect([status, body]).toEqual([200, { app: "mailocean", secret: expect.stringMatching(/^whsec_/), contractVersion: 1 }]);
    expect(calls).toMatchObject([{ path: "/api/v1/connections/events", headers: { [CONNECTION_HEADER]: id } }]);
    expect(await listConnections()).toMatchObject([{ id, app: "hydrophone", baseUrl: address, by: "Pair anna" }]);
    const [row] = await db.select().from(appConnection).where(eq(appConnection.id, id));
    expect(JSON.stringify(row)).not.toContain(theirs.slice(6));
    expect(JSON.stringify(row)).not.toContain(body.secret.slice(6));
    expect((await event({ id, secret: body.secret }, "connection.verify")).body).toEqual({ status: "applied", result: { app: "mailocean", contractVersion: 1, baseUrl: address } });
    // The same code again, and a second connection with such an app.
    const again = await pairing({ code, connectionId: randomUUID(), app: "hydrophone", baseUrl: address, secret: newSecret(), contractVersion: 1 });
    expect([again.status, (await again.json()).error.code]).toEqual([403, "code_invalid"]);
    expect(await createCode(member, sessionId, "hydrophone", address)).toEqual({ ok: false, error: "already_connected" });
    expect(await db.select().from(accountEvent).where(and(eq(accountEvent.actorId, member), like(accountEvent.detail, `%${address}%`)))).toMatchObject([{ type: "connection_code_created" }, { type: "connection_opened" }]);
  });

  it.each([
    [{ app: "adtsunami" }, 409, "wrong_app"],
    [{ contractVersion: 2 }, 409, "version_mismatch"],
    [{ baseUrl: "https://10.0.0.1" }, 403, "wrong_address"],
    [{ baseUrl: "http://example.com" }, 400, "invalid_address"],
    [{ baseUrl: "http://mailocean:3000" }, 400, "invalid_address"],
    [{ secret: newSecret() }, 409, "verify_failed"],
    [{ secret: "short" }, 400, "invalid"],
    [{ code: "ocp_guess" }, 403, "code_invalid"],
  ])("refuses %j and opens nothing", async (change, status, code) => {
    const result = await paired(change);
    expect([result.status, result.body.error.code]).toEqual([status, code]);
    expect(await db.select().from(appConnection)).toEqual([]);
  });

  it("is used up by a failed attempt, and dies after 15 minutes, with a newer code or with its member", async () => {
    const attempt = async (code: string) => (await pairing({ code, connectionId: randomUUID(), app: "hydrophone", baseUrl: address, secret: newSecret(), contractVersion: 1 })).status;
    const failed = await paired({ contractVersion: 2 });
    expect(await attempt(failed.code)).toBe(403);
    const old = await createCode(member, sessionId, "hydrophone", address);
    await createCode(member, sessionId, "hydrophone", address);
    if (old.ok) expect(await attempt(old.code)).toBe(403);
    await db.update(connectionCode).set({ expiresAt: new Date(Date.now() - 1000) });
    const late = await createCode(member, sessionId, "adtsunami", address);
    await db.update(connectionCode).set({ expiresAt: new Date(Date.now() - 1000) });
    if (late.ok) expect(await attempt(late.code)).toBe(403);

    const leaver = await join("leaver");
    const made = await createCode(leaver, await signIn(leaver), "hydrophone", address);
    if (!made.ok) throw new Error(made.error);
    await deactivateMember(member, leaver);
    const secret = newSecret();
    answer = verified(() => secret);
    expect((await pairing({ code: made.code, connectionId: randomUUID(), app: "hydrophone", baseUrl: address, secret, contractVersion: 1 })).status).toBe(403);
    expect(await listConnections()).toEqual([]);
  });
});

describe("the pairing from the other side", () => {
  it("is refused when the code was pasted with another address, which passed it on to us (K28)", async () => {
    for (const [baseUrl, code] of [["https://mail-ocean.example", "wrong_address"], ["http://mailocean:3001", "wrong_address"], [undefined, "verify_failed"]] as const) {
      const made = await createCode(member, sessionId, "hydrophone", address);
      if (!made.ok) throw new Error(made.error);
      const secret = newSecret();
      answer = async (call) => {
        const said = verified(() => secret)(call);
        return { ...said, body: { status: "applied", result: { app: "hydrophone", contractVersion: 1, baseUrl } } };
      };
      const attempt = async () => {
        const refused = await pairing({ code: made.code, connectionId: randomUUID(), app: "hydrophone", baseUrl: address, secret, contractVersion: 1 });
        return (await refused.json()).error?.code;
      };
      expect(await attempt()).toBe(code);
      expect(await attempt()).toBe("code_invalid");
    }
    expect(await db.select().from(appConnection)).toEqual([]);
  });

  it("is refused for any address but the one the code was made for, before anyone is called back (K32)", async () => {
    expect(await createCode(member, sessionId, "hydrophone", "http://mailocean:3000")).toEqual({ ok: false, error: "invalid_address" });
    expect(await createCode(member, sessionId, "hydrophone", "crm")).toEqual({ ok: false, error: "invalid_address" });
    const { status, body, code } = await paired({ baseUrl: "https://other.example" });
    expect([status, body.error.code, calls]).toEqual([403, "wrong_address", []]);
    // Used up all the same.
    expect((await (await pairing({ code, connectionId: randomUUID(), app: "hydrophone", baseUrl: address, secret: newSecret(), contractVersion: 1 })).json()).error.code).toBe("code_invalid");
  });

  it("takes an id in capitals as the same connection", async () => {
    const id = randomUUID();
    const { status, body } = await paired({ connectionId: id.toUpperCase() });
    expect(status).toBe(200);
    expect(await listConnections()).toMatchObject([{ id }]);
    expect((await event({ id: id.toUpperCase(), secret: body.secret }, "connection.verify")).status).toBe(200);
    expect(await testConnection(id)).toEqual({ ok: true });
  });

  it("is refused while we paste a code of that app, and when the member's access was reset meanwhile", async () => {
    await db.insert(appConnection).values({ id: randomUUID(), app: "hydrophone", baseUrl: address, state: "pending", createdAt: new Date() });
    expect((await paired()).body.error.code).toBe("busy");
    expect(await connect(member, sessionId, "hydrophone", address, "x")).toEqual({ ok: false, error: "busy" });
    await db.delete(appConnection);

    const helper = await join("helper");
    const made = await createCode(helper, await signIn(helper), "hydrophone", address);
    if (!made.ok) throw new Error(made.error);
    const secret = newSecret();
    answer = async (call) => {
      await setTemporaryPassword(member, helper);
      return verified(() => secret)(call);
    };
    const refused = await pairing({ code: made.code, connectionId: randomUUID(), app: "hydrophone", baseUrl: address, secret, contractVersion: 1 });
    expect([refused.status, (await refused.json()).error.code]).toEqual([403, "code_invalid"]);
    expect(await listConnections()).toEqual([]);
  });
});

describe("a code of the other app, pasted here", () => {
  /** The other app checks us with the secret we just sent, then answers with its own. */
  const theirSide = (body: object = {}, seen: { status?: number } = {}) => {
    const ours = newSecret();
    answer = async (call) => {
      if (call.path !== "/api/v1/connections/pair") return verified(() => ours)(call);
      const request = JSON.parse(call.body);
      seen.status = (await event({ id: request.connectionId, secret: request.secret }, "connection.verify")).status;
      return { status: 200, body: { app: "hydrophone", secret: ours, contractVersion: 1, ...body } };
    };
    return ours;
  };

  it("opens the connection, and both directions work", async () => {
    const seen: { status?: number } = {};
    theirSide({}, seen);
    expect(await connect(member, sessionId, "hydrophone", ` ${address}/ `, " ocp_code ")).toEqual({ ok: true });
    expect(seen.status).toBe(200);
    expect(JSON.parse(calls[0].body)).toMatchObject({ code: "ocp_code", app: "mailocean", baseUrl: "http://mailocean:3000", contractVersion: 1 });
    const [{ id }] = await listConnections();
    expect(await testConnection(id)).toEqual({ ok: true });
    expect(await connect(member, sessionId, "hydrophone", address, "x")).toEqual({ ok: false, error: "already_connected" });
  });

  it("tells the other app when it cannot open it: the session ended, or another app answered", async () => {
    for (const [body, error] of [[{}, "session_ended"], [{ app: "adtsunami" }, "wrong_app"], [{ contractVersion: 2 }, "version_mismatch"]] as const) {
      const mine = await signIn(member);
      calls = [];
      const ours = theirSide(body);
      const next = answer;
      answer = async (call) => {
        if (error === "session_ended" && call.path.endsWith("/pair")) await db.delete(session).where(eq(session.id, mine));
        // Told first: what fails here afterwards cannot leave it connected alone (K33).
        if (call.body.includes("connection.closed")) expect(await db.select().from(appConnection)).toHaveLength(1);
        return next(call);
      };
      expect(await connect(member, mine, "hydrophone", address, "x")).toEqual({ ok: false, error });
      const last = calls.at(-1);
      expect(JSON.parse(last?.body ?? "")).toMatchObject({ type: "connection.closed" });
      expect(verify({ id: last?.headers["webhook-id"] ?? "", timestamp: last?.headers["webhook-timestamp"] ?? "", signature: last?.headers["webhook-signature"] ?? "", body: Buffer.from(last?.body ?? "") }, ours)).toBe(true);
      expect(await db.select().from(appConnection)).toEqual([]);
    }
  });

  it.each([
    ["ftp://x", "invalid_address"],
    ["https://user:pass@crm.example.com", "invalid_address"],
    ["https://10.1.2.3", "address_not_allowed"],
    ["http://mailocean:3000", "invalid_address"],
  ])("does not call %s", async (to, error) => {
    expect(await connect(member, sessionId, "hydrophone", to, "x")).toEqual({ ok: false, error });
    expect(calls).toEqual([]);
    expect(await db.select().from(appConnection)).toEqual([]);
  });

  it.each([
    [{ status: 403, body: { error: { code: "code_invalid", message: "x" } } }, "code_invalid"],
    [{ status: 403, body: { error: { code: "made_up", message: "x" } } }, "pairing_failed"],
    [{ status: 200, body: { app: "hydrophone" } }, "pairing_failed"],
    [{ status: 302, body: {}, headers: { location: "https://elsewhere.example" } }, "redirected"],
  ])("says why it failed: %j", async (said, error) => {
    answer = () => said;
    expect(await connect(member, sessionId, "hydrophone", address, "x")).toEqual({ ok: false, error });
    expect(await db.select().from(appConnection)).toEqual([]);
  });
});

describe("requests over a connection", () => {
  it("need its signature, a fresh time and a known app", async () => {
    const { id, body } = await paired();
    const peer = { id, secret: body.secret as string };
    const status = async (...args: Parameters<typeof event>) => (await event(...args)).status;
    expect(await status(peer, "connection.verify", {}, { secret: newSecret() })).toBe(401);
    expect(await status(peer, "connection.verify", {}, { now: Date.now() - 6 * 60_000 })).toBe(401);
    expect(await status(peer, "connection.verify", {}, { body: "{}" })).toBe(401);
    expect(await status({ ...peer, id: randomUUID() }, "connection.verify")).toBe(401);
    expect(await status({ ...peer, id: "x" }, "connection.verify")).toBe(401);
    expect(await status(peer, "connection.verify", {}, { origin: "adtsunami" })).toBe(400);
    expect(await status(peer, "options.get", { kind: "campaigns" })).toBe(422);
  });

  it("before the pairing is done may only check who we are", async () => {
    const statuses: number[] = [];
    answer = async (call) => {
      const { connectionId: id, secret } = JSON.parse(call.body);
      for (const type of ["connection.verify", "connection.closed"] as const) statuses.push((await event({ id, secret }, type)).status);
      return { status: 500 };
    };
    expect(await connect(member, sessionId, "hydrophone", address, "x")).toEqual({ ok: false, error: "pairing_failed" });
    expect(statuses).toEqual([200, 401]);
  });

  it("end when either side disconnects, and the secrets are gone", async () => {
    const first = await paired();
    expect((await event({ id: first.id, secret: first.body.secret }, "connection.closed")).body.status).toBe("applied");
    expect((await event({ id: first.id, secret: first.body.secret }, "connection.verify")).status).toBe(410);
    expect(await disconnect(member, first.id)).toEqual({ ok: false, error: "not_found" });

    const second = await paired();
    expect(await disconnect(member, second.id)).toEqual({ ok: true, told: true });
    expect(JSON.parse(calls.at(-1)?.body ?? "")).toMatchObject({ type: "connection.closed", origin: "mailocean" });
    const third = await paired();
    answer = () => ({ status: 410 });
    expect(await testConnection(third.id)).toEqual({ ok: false, error: "closed_there" });
    for (const row of await db.select().from(appConnection)) expect(row).toMatchObject({ state: "closed", secretIn: null, secretOut: null });
    expect(await listConnections()).toEqual([]);
  });

  it("can be ended even when the secret cannot be read any more", async () => {
    const { id } = await paired();
    await db.update(appConnection).set({ secretOut: "v1.lost.a.b.c" }).where(eq(appConnection.id, id));
    expect(await disconnect(member, id)).toEqual({ ok: true, told: false });
    expect(await listConnections()).toEqual([]);
  });

  it("keep the last error on the card until the next answer", async () => {
    const { id, theirs } = await paired();
    answer = () => ({ status: 500 });
    expect(await testConnection(id)).toEqual({ ok: false, error: "http_500" });
    expect(await listConnections()).toMatchObject([{ lastError: "http_500" }]);
    // The other app's own words are not kept.
    answer = () => ({ status: 400, body: { error: { code: "call_600100200_now", message: "x" } } });
    expect(await testConnection(id)).toEqual({ ok: false, error: "bad_reply" });
    answer = verified(() => theirs);
    expect(await testConnection(id)).toEqual({ ok: true });
    expect(await listConnections()).toMatchObject([{ lastError: null }]);
  });
});

it("pairing again with the same app keeps where leads go and what stages mean, but not the consent to add people", async () => {
  const settings = { target: { pipelineId: "p", stageId: "s", ownerId: null }, stages: { s: "meeting" as const } };
  const first = await paired();
  await db.update(appConnection).set({ settings: { ...settings, acceptPeople: true } }).where(eq(appConnection.id, first.id));
  await disconnect(member, first.id);
  const second = await paired();
  expect((await db.select().from(appConnection).where(eq(appConnection.id, second.id)))[0].settings).toEqual(settings);
});

it("clears what a broken pairing left behind", async () => {
  await db.insert(appConnection).values({ id: randomUUID(), app: "hydrophone", baseUrl: address, state: "pending", createdAt: new Date(Date.now() - 2 * 3_600_000) });
  await createCode(member, sessionId, "adtsunami", address);
  await db.update(connectionCode).set({ expiresAt: new Date(Date.now() - 2 * 3_600_000) });
  await purgePairing();
  expect([await db.select().from(appConnection), await db.select().from(connectionCode)]).toEqual([[], []]);
});
