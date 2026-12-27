import { randomBytes, randomUUID } from "node:crypto";
import { count, eq, like } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { apiKey, campaignContact, contact, contactListMember, leadEvent, oceanInbox, reply, session, suppression, user } from "@/db/schema";
import { createCampaign } from "@/lib/campaigns";
import { api } from "@/lib/connect/api";
import { createKey, keyStillWorks, listKeys, revokeKey, workingKeys } from "@/lib/connect/keys";
import { addSuppressions, addToList, createContact, createList } from "@/lib/contacts";
import { addNote, addTask, setLeadDetails, setLeadStage, todayIn } from "@/lib/crm";
import { db } from "@/lib/db";
import { encodeCursor } from "@/lib/ocean/rest";
import { createMember, deactivateMember, requestPasswordReset, resetPassword, setTemporaryPassword } from "@/lib/team";
import { unsubscribeToken } from "@/lib/unsubscribe-token";
import { cpuTimer } from "@/test/cpu-timer";

const tag = randomBytes(4).toString("hex");
const valid = async (domains: Iterable<string>) => new Map([...domains].map((d) => [d, true]));
let member = "";
const keys = { read: "", pii: "", text: "", write: "" };

const call = async (key: string | null, path: string, init: { method?: string; body?: unknown; id?: string } = {}) => {
  const response = await api.handle(
    new Request(`http://localhost/api/v1${path}`, {
      method: init.method ?? "GET",
      headers: { ...(key && { authorization: `Bearer ${key}` }), ...(init.id && { "idempotency-key": init.id }) },
      ...(init.body !== undefined && { body: JSON.stringify(init.body) }),
    }),
  );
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
  keys.write = await make(["read", "write"]);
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

    // The one whose turn comes after its key was revoked changes nothing.
    const late = await make(["read", "write"]);
    const { id } = (await listKeys()).find((k) => k.last4 === late.slice(-4))!;
    expect(await db.transaction((tx) => keyStillWorks(tx, id))).toBe(true);
    await revokeKey(member, id);
    expect(await db.transaction((tx) => keyStillWorks(tx, id))).toBe(false);

    const expired = await make(["read"]);
    await db.update(apiKey).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(apiKey.last4, expired.slice(-4)));
    expect((await call(expired, "/members")).status).toBe(401);
    expect(await workingKeys(member)).toBe(4);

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
    await setLeadDetails(id, { value: 1200, ownerId: member }, member);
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
    expect(full.timeline.map((e: { kind: string }) => e.kind).sort()).toEqual(["note", "owner", "stage", "task", "value"]);
    expect(full.timeline.find((e: { kind: string }) => e.kind === "value")).toMatchObject({ valueMinor: 120_000, text: null, memberName: "Member api" });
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
    // A quoted footer would let a reader block the person, also rewritten by a mail system.
    const link = unsubscribeToken(randomUUID());
    await db.update(reply).set({ body: `Kto to? https://mail.example/u/${link} HTTPS://x.example/?url=https%3A%2F%2Fmail.example%2Fu%2F${link}&d=1 https://acme.pl/u/oferta-specjalna-2026.wersja-ostateczna` }).where(eq(reply.id, row.id));
    expect((await call(keys.text, `/replies/${row.id}`)).body.text).toBe("Kto to? https://mail.example/u/[…] HTTPS://x.example/?url=https%3A%2F%2Fmail.example%2Fu%2F[…]&d=1 https://acme.pl/u/oferta-specjalna-2026.wersja-ostateczna");
    // As long as a stored text gets, of what the pattern almost takes.
    for (const unit of ["a", "a.", `${"a".repeat(20)}.`, "%2F", "%252Fa-"]) {
      await db.update(reply).set({ body: unit.repeat(20_000 / unit.length) }).where(eq(reply.id, row.id));
      const took = cpuTimer();
      expect((await call(keys.text, `/replies/${row.id}`)).status).toBe(200);
      expect(took(), unit).toBeLessThan(300);
    }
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
    // Reading, adding and changing: nothing can be deleted or replaced.
    expect(new Set(methods)).toEqual(new Set(["get", "post", "patch"]));
  });

  it("queues a burst, refuses the rest of it, and still answers another key", async () => {
    const eager = await make(["read"]);
    const burst = Array.from({ length: 60 }, () => call(eager, "/leads?limit=100"));
    const other = await call(keys.pii, "/leads?limit=1");
    const statuses = (await Promise.all(burst)).map((a) => a.status);
    expect(other.status).toBe(200);
    expect(new Set(statuses)).toEqual(new Set([200, 429]));
    expect((await call(eager, "/leads?limit=1")).status).toBe(200);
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

describe("writing", () => {
  const post = (path: string, body: unknown, id: string = randomUUID(), key = keys.write) => call(key, path, { method: "POST", body, id });
  // A real domain that takes mail, so the DNS check passes without a fake.
  const fresh = () => `api.${randomBytes(5).toString("hex")}@gmail.com`;

  it("needs the write scope and an Idempotency-Key", async () => {
    expect(await post("/contacts", { email: fresh() }, randomUUID(), keys.text)).toMatchObject({ status: 403, body: { error: { code: "missing_scope" } } });
    expect(await call(keys.write, "/contacts", { method: "POST", body: { email: fresh() } })).toMatchObject({ status: 400, body: { error: { code: "idempotency_key_required" } } });
  });

  it("adds a contact once under parallel repeats, names the key, and puts it on no list", async () => {
    const email = fresh();
    const id = randomUUID();
    const answers = await Promise.all(Array.from({ length: 10 }, () => post("/contacts", { email, firstName: " Ala " }, id)));
    expect(new Set(answers.map((a) => JSON.stringify(a.body))).size).toBe(1);
    expect(answers[0]).toMatchObject({ status: 201, body: { created: true } });
    const [row] = await db.select().from(contact).where(eq(contact.email, email));
    expect(row).toMatchObject({ firstName: "Ala", createdById: null, originKind: "api_key", originName: `Key ${tag}` });
    expect(await db.select().from(contactListMember).where(eq(contactListMember.contactId, row.id))).toEqual([]);
    expect(await post("/contacts", { email: fresh() }, id)).toMatchObject({ status: 422, body: { error: { code: "idempotency_key_reused" } } });
    const stored = await db.select().from(oceanInbox);
    expect(JSON.stringify(stored)).not.toContain(email);
    expect(JSON.stringify(stored)).not.toContain(id);
    expect(await post("/contacts", { email: fresh(), listIds: [randomUUID()] })).toMatchObject({ status: 400 });
  });

  it("fills only empty fields of a saved contact and refuses a blocked address", async () => {
    const email = fresh();
    const made = await createContact(member, { email, firstName: "Ola", custom: { miasto: "Kraków", profil: "https://linkedin.com/in/ola-n" } }, valid);
    if (!made.ok) throw new Error(made.error);
    // The city and the LinkedIn address are there under other names.
    expect(await post("/contacts", { email: email.toUpperCase(), firstName: "Inna", company: "Acme", customFields: { city: "Łódź", linkedin: "https://linkedin.com/in/kto-inny", size: "10" } })).toMatchObject({ status: 200, body: { id: made.id, created: false } });
    const [row] = await db.select().from(contact).where(eq(contact.id, made.id));
    expect(row).toMatchObject({ firstName: "Ola", company: "Acme", customFields: { miasto: "Kraków", profil: "https://linkedin.com/in/ola-n", size: "10" }, createdById: member, originKind: null });
    // Nothing new: the version stays, so a daily repeat does not look like a change.
    await post("/contacts", { email, company: "Other" });
    const [same] = await db.select({ at: contact.updatedAt }).from(contact).where(eq(contact.id, made.id));
    expect(same.at).toEqual(row.updatedAt);

    // Fields go into mails: one line only, never while a sequence runs, and the sending time is the members' choice.
    const lines = fresh();
    const added = await post("/contacts", { email: lines, firstName: "Ala\nBcc: x" });
    expect((await db.select().from(contact).where(eq(contact.id, added.body.id)))[0].firstName).toBe("Ala Bcc: x");
    expect((await post("/contacts", { email: lines, customFields: { timezone: "Asia/Tokyo" } })).body.error.code).toBe("time_zone_set_by_members");
    const running = await createCampaign(member, `Running ${tag}`, null);
    if (!running.ok) throw new Error(running.error);
    await db.insert(campaignContact).values({ campaignId: running.id, contactId: added.body.id });
    expect((await post("/contacts", { email: lines, company: "Acme" })).body.error.code).toBe("in_campaign");
    expect(await post("/contacts", { email: lines, firstName: "Ola" })).toMatchObject({ status: 200 });

    const blocked = fresh();
    expect(await post("/blocklist", { email: blocked })).toMatchObject({ status: 201, body: { blocked: true } });
    expect((await db.select().from(suppression).where(eq(suppression.value, blocked)))[0]).toMatchObject({ kind: "email", createdById: null, originName: `Key ${tag}` });
    expect(await post("/contacts", { email: blocked })).toMatchObject({ status: 422, body: { error: { code: "blocked" } } });
  });

  it("changes a lead only from the version that was read, all of it or nothing", async () => {
    const id = await person();
    // In capitals it is the same lead, also for the check who decides about it.
    const patch = (body: unknown) => call(keys.write, `/leads/${id.toUpperCase()}`, { method: "PATCH", body });
    const { version } = (await call(keys.write, `/contacts/${id}`)).body;
    expect(await patch({ version, valueMinor: 10_000, currency: "PLN" })).toMatchObject({ status: 422, body: { error: { code: "not_a_lead" } } });
    // The owner is refused, so the stage before it is undone too.
    expect(await patch({ version, stage: "meeting", ownerId: "nobody" })).toMatchObject({ status: 422, body: { error: { code: "member_not_active" } } });
    expect((await call(keys.write, `/contacts/${id}`)).body).toMatchObject({ stage: null, version });

    const changed = await patch({ version, stage: "meeting", valueMinor: 120_000, currency: "PLN", ownerId: member });
    expect(changed).toMatchObject({ status: 200, body: { id } });
    expect((await call(keys.write, `/leads/${id}`)).body).toMatchObject({ stage: "meeting", valueMinor: 120_000, owner: { id: member }, version: changed.body.version });
    const { timeline } = (await call(keys.write, `/leads/${id}`)).body;
    expect(timeline.map((e: { kind: string; origin: unknown }) => [e.kind, e.origin]).sort()).toEqual(["owner", "stage", "value"].map((kind) => [kind, { kind: "api_key" }]));
    expect(await patch({ version, stage: "won" })).toMatchObject({ status: 409, body: { error: { code: "version_conflict" } } });
    for (const bad of [{ valueMinor: 150 , currency: "PLN" }, { valueMinor: 100 }, { valueMinor: null, currency: "PLN" }]) expect((await patch({ version: changed.body.version, ...bad })).body.error.code).toBe("value_invalid");
    const [{ total }] = await db.select({ total: count() }).from(leadEvent).where(eq(leadEvent.contactId, id));
    expect(total).toBe(1);
  });

  it("adds notes and tasks once", async () => {
    const id = await person();
    const key = randomUUID();
    for (let i = 0; i < 2; i++) expect(await post(`/contacts/${id}/notes`, { text: "Prosi o ofertę" }, key)).toMatchObject({ status: 201 });
    expect(await post(`/contacts/${randomUUID()}/notes`, { text: "x" })).toMatchObject({ status: 404 });
    expect(await post(`/contacts/${id}/tasks`, { title: "Zadzwonić", dueOn: todayIn(), assigneeId: "nobody" })).toMatchObject({ status: 422, body: { error: { code: "member_not_active" } } });
    expect(await post(`/contacts/${id}/tasks`, { title: "Zadzwonić", dueOn: todayIn(new Date(Date.now() - 2 * 86_400_000)), assigneeId: member })).toMatchObject({ status: 422, body: { error: { code: "invalid_task" } } });
    const task = await post(`/contacts/${id}/tasks`, { title: "Zadzwonić", dueOn: todayIn(), assigneeId: member });
    expect(task).toMatchObject({ status: 201, body: { id: expect.any(String) } });
    await setLeadStage(id, "new", member);
    const lead = (await call(keys.pii, `/leads/${id}`)).body;
    expect(lead.timeline.filter((e: { kind: string }) => e.kind === "note")).toMatchObject([{ text: "Prosi o ofertę", memberName: null, origin: { name: `Key ${tag}` } }]);
    expect(lead.tasks).toMatchObject([{ title: "Zadzwonić", doneAt: null }]);
  });
});
