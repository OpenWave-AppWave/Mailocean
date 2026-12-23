import { randomBytes, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { apiKey, brandSender, contact, erasedAddress, oceanInbox, outgoingMail, session } from "@/db/schema";
import { addSuppressions } from "@/lib/contacts";
import { db } from "@/lib/db";
import { addressHash, keepAway } from "@/lib/erased-address";
import { DEFAULT_LOOK } from "@/lib/mailing/brand-look";
import { saveBrand, saveSender } from "@/lib/mailing/brands";
import { type Payload, payloadAad } from "@/lib/mailing/queue";
import { readyTemplate } from "@/lib/mailing/ready-templates";
import { saveTemplate } from "@/lib/mailing/templates";
import { decryptSecret } from "@/lib/secrets";
import { createMember } from "@/lib/team";
import { api } from "./api";
import { createKey, revokeKey } from "./keys";
import { sendApi, statusApi } from "./mail";
import { POST as assistant } from "@/app/api/mcp/route";

const tag = () => randomBytes(4).toString("hex");
const yes = async () => true;
let member = "";
const brands: { id: string; key: string; keyId: string }[] = [];

const request = (key: string, path: string, body?: unknown, id: string = randomUUID()) =>
  new Request(`http://localhost/api/v1${path}`, { method: body === undefined ? "GET" : "POST", headers: { authorization: `Bearer ${key}`, ...(body !== undefined && { "idempotency-key": id }) }, ...(body !== undefined && { body: JSON.stringify(body) }) });
const read = async (response: Response) => ({ status: response.status, body: await response.json() });
const send = async (key: string, body: unknown, id?: string) => read(await sendApi.handle(request(key, "/mail", body, id)));
const status = async (key: string, id: string) => read(await statusApi.handle(request(key, `/mail/${id}`)));
const VALUES = { orderNumber: "A-17", orderUrl: "https://shop.example.com/o/17", items: "Kurtka, 1 szt.", total: "249 zł" };
const order = (over: { values?: object; [key: string]: unknown } = {}) => ({ template: "order-confirmation", to: { email: `anna.${tag()}@klient.example`, name: "Anna Nowak" }, ...over, values: { ...VALUES, ...over.values } });
const refused = (code: string) => ({ body: { error: { code } } });
const rowsOf = (keyId: string) => db.$count(outgoingMail, eq(outgoingMail.keyId, keyId));

async function newBrand() {
  const brand = await saveBrand(member, null, { name: `Api ${tag()}`, website: null, logoId: null, look: DEFAULT_LOOK, locale: "pl", company: null, address: null, privacyUrl: null, linkDomains: ["shop.example.com"] });
  if (!brand.ok) throw new Error(brand.error);
  const sender = await saveSender({ id: member, sessionId: "x" }, brand.id, "transactional", { fromName: "Sklep", fromEmail: `sklep@${tag()}.example.test`, replyTo: null, smtp: { host: "smtp.example.test", port: 587 }, username: "u", password: "p", perMinute: 40, dailyLimit: 100 }, async () => null, yes);
  const { key, values = [], content } = readyTemplate("order", "pl", "https://shop.example.com");
  const template = await saveTemplate(member, { brandId: brand.id, kind: "transactional" }, { ...content, name: "Zamówienie", key: key ?? null, values }, yes);
  if (!sender.ok || !template.ok) throw new Error("setup");
  return { id: brand.id, ...(await newKey(brand.id)) };
}
async function newKey(brandId: string) {
  const made = await createKey(member, "", { name: `Mail ${tag()}`, scopes: ["mail:send"], days: 90, brandId }, yes);
  if (!made.ok) throw new Error(made.error);
  const [{ id: keyId }] = await db.select({ id: apiKey.id }).from(apiKey).where(and(eq(apiKey.brandId, brandId), eq(apiKey.last4, made.key.slice(-4))));
  return { key: made.key, keyId };
}

beforeAll(async () => {
  const made = await createMember(`mail-api.${tag()}@db-test.example`, "Actor", "db-test-password-1234");
  if (!made.ok) throw new Error(made.error);
  member = made.userId;
  await db.insert(session).values({ id: randomUUID(), token: randomUUID(), userId: member, expiresAt: new Date(Date.now() + 3_600_000), updatedAt: new Date() });
  brands.push(await newBrand(), await newBrand());
});
afterAll(async () => {
  await db.delete(outgoingMail);
  await db.$client.end();
});

it("takes a template with values for one person, once per Idempotency-Key", async () => {
  const [{ key, keyId }] = brands;
  const body = order({ values: { firstName: "<b>Anna</b>" } });
  const id = randomUUID();
  const first = await send(key, body, id);
  expect(first).toEqual({ status: 201, body: { id: expect.any(String), status: "queued" } });
  expect(await Promise.all([send(key, body, id), send(key, body, id)])).toEqual([first, first]);
  expect(await send(key, order(), id)).toMatchObject({ status: 422, ...refused("idempotency_key_reused") });
  expect(await rowsOf(keyId)).toBe(1);

  const [row] = await db.select().from(outgoingMail).where(eq(outgoingMail.id, first.body.id));
  const payload = JSON.parse(decryptSecret(row.payload!, payloadAad(row.id))) as Payload;
  expect(payload).toMatchObject({ to: body.to.email, name: "Anna Nowak", subject: expect.stringContaining("A-17") });
  expect(payload.html).toContain("https://shop.example.com/o/17");
  expect(payload.html).toContain("&lt;b&gt;Anna");
  expect(payload.html).not.toContain("{{");
  // Nothing readable stays: neither in the queue nor where repeated requests are known by.
  const kept = JSON.stringify([row, await db.select().from(oceanInbox).where(eq(oceanInbox.sourceId, keyId))]);
  for (const secret of ["A-17", "Kurtka", "Nowak"]) expect(kept).not.toContain(secret);
});

it("answers what is wrong with a request, by the name of the value and never its content", async () => {
  const [{ key, keyId }] = brands;
  const before = await rowsOf(keyId);
  const cases: [object, number, string][] = [
    [order({ template: "no-such" }), 404, "template_not_found"],
    [order({ values: { total: "" } }), 422, "missing_value"],
    [order({ values: { extra: "x" } }), 422, "unknown_value"],
    ...["http://shop.example.com/o", "https://evil.example/o", "https://shop.example.com.evil.example/", "https://a@shop.example.com/", "https://shop.example.com:8443/", "https://shop.example.com/ https://evil.example/", "https://shop.example.com/\nhttps://evil.example/", "https://shop.example.com\\@evil.example/", "javascript:alert(1)", "/o/17"].map((orderUrl) => [order({ values: { orderUrl } }), 422, "link_not_allowed"] as [object, number, string]),
    ...["zobacz https://evil.example", "WWW.evil.example", "//203.0.113.7/x"].map((items) => [order({ values: { items } }), 422, "link_not_allowed"] as [object, number, string]),
    [order({ to: { email: "not-an-address" } }), 400, "invalid_body"],
    [order({ to: { email: "a@example.com, b@example.com" } }), 400, "invalid_body"],
    [order({ subject: "Mine" }), 400, "invalid_body"],
    [order({ html: "<p>Mine</p>" }), 400, "invalid_body"],
  ];
  for (const [body, code, error] of cases) {
    const answer = await send(key, body);
    expect(answer, JSON.stringify(body)).toMatchObject({ status: code, ...refused(error) });
    expect(JSON.stringify(answer.body)).not.toContain("evil");
  }
  expect(await rowsOf(keyId)).toBe(before);
});

it("parts the dots of a site's name in a text, so that no mail program makes a link of it", async () => {
  const [{ key }] = brands;
  const to = { email: `anna.${tag()}@klient.example` };
  const { body } = await send(key, order({ to, values: { firstName: "Wygrana: evil.com/login lub x@evil.co.uk", items: `ul.Długa 5, 49.00 zł, v2.1, konto ${to.email}, shop.example.com. pomoc@shop.example.com cafe\u0301.com` } }));
  const [{ payload }] = await db.select({ payload: outgoingMail.payload }).from(outgoingMail).where(eq(outgoingMail.id, body.id));
  const { html, text } = JSON.parse(decryptSecret(payload!, payloadAad(body.id))) as Payload;
  for (const made of [html, text]) {
    expect(made).toContain("evil. com/login lub x@evil. co. uk");
    expect(made).toContain(`ul. Długa 5, 49.00 zł, v2.1, konto ${to.email}, shop.example.com. pomoc@shop.example.com cafe\u0301. com`);
  }
});

it("opens nothing but its brand's mail, and stops at once when it is revoked", async () => {
  const [mine, theirs] = brands;
  for (const path of ["/contacts", "/members", "/leads", "/stats"]) expect((await api.handle(request(mine.key, path))).status, path).toBe(401);
  expect((await assistant(new Request("http://localhost/api/mcp", { method: "POST", headers: { authorization: `Bearer ${mine.key}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) }))).status).toBe(401);
  const reader = await createKey(member, "", { name: `Read ${tag()}`, scopes: ["read", "write"], days: 90 }, yes);
  expect(reader.ok && (await send(reader.key, order()))).toMatchObject({ status: 403, ...refused("missing_scope") });
  // A kind of its own: never together with other permissions, always for one brand.
  for (const input of [{ scopes: ["mail:send"] }, { scopes: ["mail:send", "read"], brandId: mine.id }, { scopes: ["read"], brandId: mine.id }, { scopes: ["mail:send"], brandId: randomUUID() }]) expect(await createKey(member, "", { name: "x", days: 90, ...input }, yes)).toEqual({ ok: false, error: "invalid_key_options" });

  const { body } = await send(mine.key, order());
  expect(await status(mine.key, body.id)).toEqual({ status: 200, body: { id: body.id, status: "queued", sentAt: null, error: null, bounce: null, complained: false } });
  // Another key's message, also of the same brand, looks like one that never was.
  const [unknown, foreign, sibling] = [await status(mine.key, randomUUID()), await status(theirs.key, body.id), await status((await newKey(mine.id)).key, body.id)];
  expect(unknown.status).toBe(404);
  expect([foreign, sibling]).toEqual([unknown, unknown]);

  const { key, keyId } = await newKey(mine.id);
  const waiting = await send(key, order());
  expect(waiting.status).toBe(201);
  await revokeKey(member, keyId);
  // Somebody else may have had it: what it left in the queue does not go out either.
  expect((await db.select().from(outgoingMail).where(eq(outgoingMail.id, waiting.body.id)))[0]).toMatchObject({ status: "failed", error: "key_revoked", payload: null });
  expect((await send(key, order())).status).toBe(401);
});

it("writes to people who unsubscribed or were erased, without remembering the erased", async () => {
  const [{ key }] = brands;
  const [blocked, erased] = [`b.${tag()}@klient.example`, `e.${tag()}@klient.example`];
  await addSuppressions(member, [{ kind: "email", value: blocked }]);
  await keepAway([{ hash: addressHash(erased), unsubscribed: true }]);
  const [a, b] = [await send(key, order({ to: { email: blocked } })), await send(key, order({ to: { email: erased } }))];
  expect([a.status, b.status]).toEqual([201, 201]);
  expect((await db.select({ to: outgoingMail.toEmail }).from(outgoingMail).where(eq(outgoingMail.id, a.body.id)))[0].to).toBe(blocked);
  expect((await db.select({ to: outgoingMail.toEmail }).from(outgoingMail).where(eq(outgoingMail.id, b.body.id)))[0].to).toBeNull();
  expect(await db.$count(erasedAddress, eq(erasedAddress.hash, addressHash(erased)))).toBe(1);
  expect(await db.$count(contact, eq(contact.email, erased))).toBe(0);
});

it("refuses an address that refused mail for good, for a month or until a member allows it", async () => {
  const [{ key }, other] = brands;
  const to = { email: `dead.${tag()}@klient.example` };
  const { body } = await send(key, order({ to }));
  const bounced = (at: Date) => db.update(outgoingMail).set({ status: "sent", payload: null, bounce: "hard", bouncedAt: at }).where(eq(outgoingMail.id, body.id));
  await bounced(new Date());
  expect(await status(key, body.id)).toMatchObject({ body: { status: "sent", bounce: "hard" } });
  expect(await send(key, order({ to }))).toMatchObject({ status: 422, ...refused("address_refused") });
  // Another brand learns nothing about it.
  expect((await send(other.key, order({ to }))).status).toBe(201);
  await bounced(new Date(Date.now() - 31 * 86_400_000));
  expect((await send(key, order({ to }))).status).toBe(201);
});

it("holds to the limits of a person, of the sender's day and of its state", async () => {
  const { id, key } = await newBrand();
  const to = { email: `often.${tag()}@klient.example` };
  for (let i = 0; i < 20; i++) expect((await send(key, order({ to }))).status).toBe(201);
  expect(await send(key, order({ to: { email: to.email.toUpperCase() } }))).toMatchObject({ status: 422, ...refused("too_many_for_recipient") });
  expect((await send(key, order())).status).toBe(201);
  const change = (values: Partial<typeof brandSender.$inferInsert>) => db.update(brandSender).set(values).where(eq(brandSender.brandId, id));
  // Two at the same moment for the last place of the day.
  await change({ dailyLimit: 22 });
  expect((await Promise.all([send(key, order()), send(key, order())])).map((r) => r.status).sort()).toEqual([201, 422]);
  expect(await send(key, order())).toMatchObject({ status: 422, ...refused("daily_limit") });
  // What a revoked key left untried takes no place; what waits since yesterday, or was tried today, does.
  const rows = await db.select({ id: outgoingMail.id }).from(outgoingMail).where(eq(outgoingMail.brandId, id));
  const set = (i: number, values: Partial<typeof outgoingMail.$inferInsert>) => db.update(outgoingMail).set(values).where(eq(outgoingMail.id, rows[i].id));
  const yesterday = new Date(Date.now() - 86_400_000 + 60_000);
  await set(0, { createdAt: yesterday });
  await set(1, { createdAt: yesterday, status: "sent", payload: null, attemptedAt: new Date() });
  expect(await send(key, order())).toMatchObject(refused("daily_limit"));
  await set(2, { status: "failed", error: "key_revoked", payload: null });
  expect((await send(key, order())).status).toBe(201);
  await change({ dailyLimit: 100, status: "auth_failed" });
  expect(await send(key, order())).toMatchObject({ status: 409, ...refused("sender_not_ready") });
  await change({ status: "ok", autoPause: { at: "", reason: "rate", sent: 100, bounced: 20 } });
  expect(await send(key, order())).toMatchObject({ status: 409, ...refused("sender_not_ready") });
  await db.delete(brandSender).where(eq(brandSender.brandId, id));
  expect(await send(key, order())).toMatchObject({ status: 409, ...refused("sender_not_ready") });
});

it("reads the status 60 times a minute, and describes itself with the rest of the API", async () => {
  const { key } = await newKey(brands[1].id);
  for (let i = 0; i < 60; i++) await status(key, randomUUID());
  expect((await status(key, randomUUID())).status).toBe(429);
  expect((await send(key, order())).status).toBe(201);
  const { paths } = (await (await api.handle(new Request("http://localhost/api/v1/openapi.json"))).json()) as { paths: object };
  expect(Object.keys(paths)).toEqual(expect.arrayContaining(["/mail", "/mail/{id}"]));
});
