import { randomBytes, randomUUID } from "node:crypto";
import { eq, like } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { apiKey, contact, reply, session, user } from "@/db/schema";
import { createCampaign } from "@/lib/campaigns";
import { api } from "@/lib/connect/api";
import { createKey, listKeys, revokeKey, workingKeys } from "@/lib/connect/keys";
import { addSuppressions, addToList, createContact, createList } from "@/lib/contacts";
import { addNote, addTask, setLeadDetails, setLeadStage, todayIn } from "@/lib/crm";
import { db } from "@/lib/db";
import { encodeCursor } from "@/lib/ocean/rest";
import { createMember, deactivateMember, requestPasswordReset, resetPassword, setTemporaryPassword } from "@/lib/team";

const tag = randomBytes(4).toString("hex");
const valid = async (domains: Iterable<string>) => new Map([...domains].map((d) => [d, true]));
let member = "";
const keys = { read: "", pii: "", text: "" };

const call = async (key: string | null, path: string) => {
  const response = await api.handle(new Request(`http://localhost/api/v1${path}`, { headers: key ? { authorization: `Bearer ${key}` } : {} }));
  return { status: response.status, headers: response.headers, body: await response.json() };
};
const signIn = async (userId: string) => {
  const id = randomUUID();
  await db.insert(session).values({ id, token: randomUUID(), userId, expiresAt: new Date(Date.now() + 3_600_000), updatedAt: new Date() });
  return id;
};
const make = async (scopes: string[], userId = member) => {
  const made = await createKey(userId, await signIn(userId), { name: `Key ${tag}`, scopes, days: 90 });
  if (!made.ok) throw new Error(made.error);
  return made.key;
};
const join = async (name: string) => {
  const made = await createMember(`${name}.${tag}@db-test.example`, `Member ${name}`, `pass-${randomBytes(12).toString("hex")}`);
  if (!made.ok) throw new Error(made.error);
  return made.userId;
};
const person = async (fields: Partial<Parameters<typeof createContact>[1]> = {}) => {
  const made = await createContact(member, { email: `anna.${randomBytes(3).toString("hex")}@secret-${tag}.example`, firstName: "Sekretna", lastName: "Kowalska", company: "Kowalska Studio", phone: "+48600999111", ...fields }, valid);
  if (!made.ok) throw new Error(made.error);
  return made.id;
};
const PERSONAL = ["Sekretna", "Kowalska", `secret-${tag}`, "+48600999111", "tajna notatka", "tajne zadanie", "Member api", "Lista prywatna"];

beforeAll(async () => {
  member = await join("api");
  keys.read = await make(["read"]);
  keys.pii = await make(["read", "pii:read"]);
  keys.text = await make(["read", "pii:read", "replies:read"]);
});

afterAll(async () => {
  await db.delete(apiKey).where(like(apiKey.name, `%${tag}`));
  await db.$client.end();
});

describe("keys", () => {
  it("work until revoked or expired and refuse anything else", async () => {
    expect((await call(keys.read, "/members")).status).toBe(200);
    expect(await call(null, "/members")).toMatchObject({ status: 401, body: { error: { code: "unauthorized" } } });
    expect((await call(`${keys.read.slice(0, -4)}AAAA`, "/members")).status).toBe(401);

    const revoked = await make(["read"]);
    const row = (await listKeys()).find((k) => k.last4 === revoked.slice(-4));
    expect(await revokeKey(member, row?.id ?? "")).toEqual({ ok: true });
    expect(await revokeKey(member, row?.id ?? "")).toEqual({ ok: false, error: "not_found" });
    expect((await call(revoked, "/members")).status).toBe(401);

    const expired = await make(["read"]);
    await db.update(apiKey).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(apiKey.last4, expired.slice(-4)));
    expect((await call(expired, "/members")).status).toBe(401);
    expect(await workingKeys(member)).toBe(3);

    const stored = await db.select().from(apiKey).where(like(apiKey.name, `%${tag}`));
    expect(JSON.stringify(stored)).not.toContain(keys.read);
    // A reply's text is personal data: the scope alone is refused.
    expect(await createKey(member, await signIn(member), { name: "x", scopes: ["read", "replies:read"], days: null })).toEqual({ ok: false, error: "invalid_key_options" });
  });

  it("stop when their creator is deactivated, gets a temporary password or resets the password", async () => {
    const ways = {
      deactivated: (id: string) => deactivateMember(member, id),
      temporary: (id: string) => setTemporaryPassword(member, id),
      reset: async (id: string) => {
        const [row] = await db.select({ email: user.email }).from(user).where(eq(user.id, id));
        const link = await requestPasswordReset(row.email, "test");
        return resetPassword(link?.token ?? "", `new-${randomBytes(12).toString("hex")}`);
      },
    };
    for (const [name, stop] of Object.entries(ways)) {
      const id = await join(name);
      const key = await make(["read"], id);
      const oldSession = await signIn(id);
      expect((await call(key, "/members")).status).toBe(200);
      expect(await stop(id)).toMatchObject({ ok: true });
      expect((await call(key, "/members")).status, name).toBe(401);
      // Coming back does not bring the key back, and a session that ended cannot make a new one.
      await db.update(user).set({ deactivatedAt: null }).where(eq(user.id, id));
      expect((await call(key, "/members")).status, name).toBe(401);
      expect(await createKey(id, oldSession, { name: `Key ${tag}`, scopes: ["read"], days: null }), name).toEqual({ ok: false, error: "unauthorized" });
    }
  });
});

describe("reading", () => {
  it("leaves personal data out unless the key may read it", async () => {
    const id = await person();
    const list = await createList(member, `Lista prywatna ${tag}`);
    if (list.ok) await addToList(list.id, [id]);
    await setLeadStage(id, "meeting", member);
    await setLeadDetails(id, { value: 1200, ownerId: member });
    await addNote(id, member, "tajna notatka");
    await addTask(id, member, { title: "tajne zadanie", dueOn: todayIn(), assigneeId: member });
    const paths = ["/contacts?limit=100", `/contacts/${id}`, "/leads?limit=100", `/leads/${id}`, "/members"];
    for (const path of paths) {
      const { status, body } = await call(keys.read, path);
      expect(status, path).toBe(200);
      const text = JSON.stringify(body);
      for (const value of PERSONAL) expect(text, `${path}: ${value}`).not.toContain(value);
    }
    const full = (await call(keys.pii, `/leads/${id}`)).body;
    expect(full).toMatchObject({ firstName: "Sekretna", stage: "meeting", valueMinor: 120_000, currency: "PLN", owner: { id: member, name: "Member api" }, blocked: false });
    expect(full.timeline.map((e: { kind: string }) => e.kind).sort()).toEqual(["note", "stage", "task"]);
    expect(full.timeline.find((e: { kind: string }) => e.kind === "stage")).toMatchObject({ fromStage: null, toStage: "meeting", origin: null });

    await addSuppressions(member, [{ kind: "email", value: full.email }]);
    expect((await call(keys.read, `/contacts/${id}`)).body.blocked).toBe(true);
  });

  it("pages through contacts added in the same moment, each once, while new ones arrive", async () => {
    const at = new Date("2031-01-01T00:00:00.123Z");
    const ids = await Promise.all(Array.from({ length: 5 }, (_, i) => person({ email: `page${i}@p-${tag}.example` })));
    for (const id of ids) await db.update(contact).set({ createdAt: at }).where(eq(contact.id, id));
    const seen: string[] = [];
    let next: string | null = null;
    do {
      const { body }: { body: { items: { id: string }[]; nextCursor: string | null } } = await call(keys.read, `/contacts?limit=2${next ? `&cursor=${next}` : ""}`);
      seen.push(...body.items.map((c) => c.id));
      next = body.nextCursor;
      if (seen.length === 2) await person({ email: `later@p-${tag}.example` });
    } while (next && seen.length < 6);
    expect(seen.slice(0, 5).sort()).toEqual([...ids].sort());
    for (const id of ids) await db.delete(contact).where(eq(contact.id, id));
  });

  it("refuses broken filters, cursors, ids and periods instead of guessing", async () => {
    for (const path of ["/contacts?unknown=1", "/contacts?limit=0", "/leads?stage=nope", "/contacts?updatedSince=yesterday", "/stats?since=2026-01-01", "/stats?since=2026-05-01&until=2026-04-01", "/stats?since=0000-01-01&until=0000-01-01", "/leads?ownerId=%00", "/campaigns?status=nope"])
      expect(await call(keys.read, path), path).toMatchObject({ status: 400, body: { error: { code: "invalid_query" } } });
    for (const cursor of ["x", encodeCursor({ at: "2026-02-31T00:00:00.000000", id: randomUUID() })]) expect(await call(keys.read, `/contacts?cursor=${cursor}`)).toMatchObject({ status: 400, body: { error: { code: "invalid_cursor" } } });
    for (const path of [`/contacts/${randomUUID()}`, "/contacts/1", `/leads/${await person()}`, `/campaigns/${randomUUID()}/stats`, `/replies/${randomUUID()}`, "/settings"]) expect((await call(keys.text, path)).status, path).toBe(404);
  });

  it("gives a reply's text only to a key that may read replies", async () => {
    const id = await person();
    const [row] = await db.insert(reply).values({ contactId: id, messageId: `<${randomUUID()}@x>`, fromEmail: "anna@secret.example", fromName: "Sekretna", subject: "Tajny temat", body: "Tajna treść", summary: "Tajne streszczenie", kind: "reply", category: "interested", categorySetBy: "ai", receivedAt: new Date() }).returning();
    const listed = await call(keys.read, `/replies?contactId=${id}`);
    expect(listed.body.items).toMatchObject([{ id: row.id, category: "interested", verified: true, campaign: null }]);
    expect(JSON.stringify(listed.body)).not.toMatch(/Tajn|Sekretna|secret/);
    expect(await call(keys.pii, `/replies/${row.id}`)).toMatchObject({ status: 403, body: { error: { code: "missing_scope" } } });
    expect((await call(keys.text, `/replies/${row.id}`)).body).toMatchObject({ text: "Tajna treść", subject: "Tajny temat" });
  });

  it("describes campaigns, their progress and results, and itself without a key", async () => {
    const list = await createList(member, `Api ${tag}`);
    const made = await createCampaign(member, `Api ${tag}`, null);
    if (!made.ok || !list.ok) throw new Error("setup");
    expect((await call(keys.read, "/campaigns?status=draft&limit=1")).body.items).toContainEqual(expect.objectContaining({ id: made.id, status: "draft", steps: expect.any(Number) }));
    expect((await call(keys.read, `/campaigns/${made.id}/stats`)).body).toMatchObject({ enrolled: 0, stopped: { replied: 0, unsubscribed: 0 }, sentToday: 0 });
    expect((await call(keys.read, "/stats")).status).toBe(200);
    expect((await call(keys.read, "/stats?since=2026-01-01&until=2026-01-31")).body).toMatchObject({ since: "2025-12-31T23:00:00.000Z", until: "2026-01-31T23:00:00.000Z" });
    const document = (await call(null, "/openapi.json")).body;
    expect(Object.keys(document.paths)).toEqual(expect.arrayContaining(["/contacts", "/leads/{id}", "/replies/{id}"]));
    const methods = Object.values(document.paths as Record<string, object>).flatMap((p) => Object.keys(p));
    expect(new Set(methods)).toEqual(new Set(["get"]));
  });

  it("prepares a few answers at a time and still answers every one", async () => {
    const answers = await Promise.all(Array.from({ length: 30 }, () => call(keys.pii, "/leads?limit=100")));
    expect(answers.every((a) => a.status === 200)).toBe(true);
  });

  it("stops a key that asks too often, not the others", async () => {
    const busy = await make(["read"]);
    let last = 200;
    for (let i = 0; i < 121; i++) last = (await call(busy, "/settings")).status;
    expect(last).toBe(429);
    expect(Number((await call(busy, "/settings")).headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await call(keys.read, "/settings")).status).toBe(404);
  });
});
