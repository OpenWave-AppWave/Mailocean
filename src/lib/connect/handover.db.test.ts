import { randomBytes, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { appConnection, campaignContact, contact, externalRef, oceanOutbox, oceanProposal, reply } from "@/db/schema";
import { createCampaign } from "@/lib/campaigns";
import { addSuppressions, createContact, deleteContacts } from "@/lib/contacts";
import { setLeadDetails, setLeadStage } from "@/lib/crm";
import { db } from "@/lib/db";
import { errorBody, parseEvent } from "@/lib/ocean/contract";
import { newSecret, verify } from "@/lib/ocean/signature";
import { encryptSecret } from "@/lib/secrets";
import { createMember } from "@/lib/team";

vi.hoisted(() => {
  process.env.OCEAN_TEST_HOSTS = "127.0.0.1,mailocean";
  process.env.OCEAN_TEST_BASE_URL = "http://mailocean:3000";
});
const { disconnect } = await import("./connections");
const { deliverEvents } = await import("./deliver");
const { handoverStates, handoverWindow, printNow, retryHandover, sendLeads } = await import("./handover");

const tag = randomBytes(4).toString("hex");
const target = { pipelineId: "p1", stageId: "s1", ownerId: null };
let member = "";
let connectionId = "";
let address = "";
let server: Server;
const secret = newSecret();
type Said = { status: number; body?: unknown };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let events: { id: string; type: string; actor: { name: string } | null; data: any }[] = [];
let answer: (event: (typeof events)[number]) => Said | Promise<Said>;

const made = (event: { data: { ref: { id: string } } }, n = 1): Said => ({
  status: 200,
  body: { status: "applied", result: { person: { id: `person-${event.data.ref.id}`, url: `${address}/people/1` }, deal: { id: `deal-${event.data.ref.id}-${n}`, url: `${address}/deals/${n}` }, created: { person: true, deal: true } } },
});
const lead = async (extra: Partial<Parameters<typeof createContact>[1]> = {}) => {
  const saved = await createContact(member, { email: `l${randomBytes(4).toString("hex")}@klient-${tag}.example`, firstName: "Łucja", lastName: "Wrońska", company: "Ogrody Sp. z o.o.", phone: "+48 600 100 200", ...extra }, async (d) => new Map([...d].map((x) => [x, true])));
  if (!saved.ok) throw new Error(saved.error);
  await setLeadStage(saved.id, "meeting", member);
  return saved.id;
};
const answered = async (contactId: string, extra: Partial<typeof reply.$inferInsert> = {}) =>
  (await db.insert(reply).values({ contactId, messageId: `<${randomUUID()}@x>`, fromEmail: "lucja@inna.example", fromName: "Łucja", subject: "Re: Oferta", body: "Proszę o telefon", kind: "reply", category: "interested", receivedAt: new Date(), ...extra }).returning({ id: reply.id }))[0].id;
const state = async (id: string) => (await handoverStates([id]))?.get(id);
const row = async (id: string) => (await db.select().from(oceanOutbox).where(eq(oceanOutbox.id, id)))[0];
/** As the member saw it in the window; the window itself has tests of its own. */
const confirmed = async (contactId: string, replyId: string | null = null) => ({ contactId, replyId, seen: (await printNow({ contactId, replyId })) ?? "" });
const queue = async (contactId: string, replyId: string | null = null) => {
  const sent = await sendLeads(member, connectionId, [await confirmed(contactId, replyId)], target);
  if (!sent.ok) throw new Error(sent.error);
  return sent.ids[0];
};
const connected = async () => {
  connectionId = randomUUID();
  const seal = (field: string) => encryptSecret(secret, `app_connection:${connectionId}:${field}`);
  await db.insert(appConnection).values({ id: connectionId, app: "hydrophone", baseUrl: address, state: "active", secretOut: seal("secret_out"), secretIn: seal("secret_in"), createdById: member, activatedAt: new Date() });
};
const clear = async () => {
  await db.delete(externalRef);
  await db.delete(oceanOutbox);
  await db.delete(appConnection);
};

beforeAll(async () => {
  const created = await createMember(`handover.${tag}@db-test.example`, "Hanna Handlowa", `pass-${randomBytes(12).toString("hex")}`);
  if (!created.ok) throw new Error(created.error);
  member = created.userId;
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", async () => {
      const body = Buffer.concat(chunks);
      const header = (name: string) => String(request.headers[name] ?? "");
      if (!verify({ id: header("webhook-id"), timestamp: header("webhook-timestamp"), signature: header("webhook-signature"), body }, secret)) return response.writeHead(401).end("{}");
      const event = JSON.parse(body.toString("utf8"));
      expect(parseEvent(event).ok).toBe(true);
      events.push(event);
      const said = await answer(event);
      // Applied, but the answer never arrives.
      if (said.status === 0) return request.socket.destroy();
      response.writeHead(said.status, { "content-type": "application/json" }).end(JSON.stringify(said.body ?? {}));
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
beforeEach(async () => {
  await clear();
  await connected();
  events = [];
  answer = (event) => made(event);
});
afterAll(async () => {
  await clear();
  server.close();
  await db.$client.end();
});

describe("the window", () => {
  const options = { kind: "deals", pipelines: [{ id: "p0", name: "Pusty", stages: [] }, { id: "p1", name: "Sprzedaż", stages: [{ id: "s1", name: "Nowe" }] }], members: [{ id: "m1", name: "Hanna", email: `HANDOVER.${tag}@db-test.example` }] };

  it("shows what will leave, with the newest reply, and sends nothing", async () => {
    answer = () => ({ status: 200, body: { status: "applied", result: options } });
    const id = await lead();
    await setLeadDetails(id, { value: 1500 }, member);
    await answered(id, { receivedAt: new Date(Date.now() - 60_000), body: "Starsza" });
    const newest = await answered(id);
    const window = await handoverWindow(member, [{ contactId: id }, { contactId: randomUUID() }]);
    expect(window).toMatchObject({
      ok: true,
      gone: 1,
      // The first pipeline with a stage, and the member under their own address there.
      target: { pipelineId: "p1", stageId: "s1", ownerId: "m1" },
      leads: [{ contactId: id, replyId: newest, seen: await printNow({ contactId: id, replyId: newest }), seenAlone: await printNow({ contactId: id, replyId: null }), content: { person: { name: "Łucja Wrońska" }, deal: { title: "Ogrody Sp. z o.o.", amountMinor: 150_000, currency: "PLN" }, email: { id: newest, body: "Proszę o telefon", verified: true, truncated: false } } }],
    });
    expect(events.map((e) => e.type)).toEqual(["options.get"]);
    expect(await db.select().from(oceanOutbox)).toEqual([]);
    expect(await state(id)).toMatchObject({ state: "none", url: null, error: null, managed: false });
  });

  it("says when Hydrophone is not connected, or does not answer", async () => {
    answer = () => ({ status: 500 });
    expect(await handoverWindow(member, [])).toEqual({ ok: false, error: "http_500" });
    await clear();
    expect(await handoverWindow(member, [])).toEqual({ ok: false, error: "not_connected" });
    expect(await handoverStates([randomUUID()])).toBeNull();
    expect(await sendLeads(member, connectionId, [await confirmed(await lead())], target)).toEqual({ ok: false, error: "not_connected" });
  });
});

describe("a confirmed lead", () => {
  it("goes out once with what the window showed, and links back", async () => {
    const id = await lead();
    const replyId = await answered(id);
    const event = await queue(id, replyId);
    expect(await state(id)).toMatchObject({ state: "sending" });
    // Only ids and choices wait in the database.
    expect((await row(event)).params).toEqual({ target, replyId, seen: expect.stringMatching(/^[\w-]{43}$/) });
    expect(await sendLeads(member, connectionId, [await confirmed(id, replyId)], target)).toEqual({ ok: false, error: "already_sending" });
    await Promise.all([deliverEvents([event]), deliverEvents(), deliverEvents()]);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ id: event, type: "record.send", actor: { name: "Hanna Handlowa" }, data: { ref: { type: "contact", id }, target, email: { id: replyId, from: "Łucja <lucja@inna.example>" }, attribution: null, answers: [] } });
    expect(await state(id)).toMatchObject({ state: "sent", url: `${address}/deals/1`, error: null });
    const settled = await row(event);
    expect(settled).toMatchObject({ state: "delivered", attempts: 1, result: { deal: `deal-${id}-1` } });
    expect(JSON.stringify([settled.params, settled.result])).not.toMatch(/Wrońska|klient|telefon|http/);
  });

  it("is Hydrophone's from then on: cold mail stops and a waiting proposal to change it is over", async () => {
    const id = await lead();
    const campaign = await createCampaign(member, `Handover ${tag}`, null);
    if (!campaign.ok) throw new Error(campaign.error);
    await db.insert(campaignContact).values({ campaignId: campaign.id, contactId: id });
    const propose = (kind: "lead" | "note") => ({ source: "mcp" as const, sourceId: randomUUID(), sourceName: "Claude", kind, subjectType: "contact", subjectId: id, params: {}, expiresAt: new Date(Date.now() + 60_000) });
    await db.insert(oceanProposal).values([propose("lead"), propose("note")]);
    await queue(id);
    await deliverEvents();
    expect(await db.select().from(campaignContact).where(eq(campaignContact.contactId, id))).toMatchObject([{ status: "stopped", stopReason: "crm" }]);
    const proposals = await db.select().from(oceanProposal).where(eq(oceanProposal.subjectId, id));
    expect(Object.fromEntries(proposals.map((p) => [p.kind, [p.state, p.errorCode]]))).toEqual({ lead: ["rejected", "managed_elsewhere"], note: ["pending", null] });
    expect(await setLeadStage(id, "won", member)).toEqual({ ok: false, error: "managed_elsewhere" });
  });

  it("may go again with another reply and stays one deal", async () => {
    const id = await lead();
    await queue(id);
    await deliverEvents();
    await queue(id, await answered(id));
    await deliverEvents();
    expect(events.map((e) => e.data.email?.body ?? null)).toEqual([null, "Proszę o telefon"]);
    expect(await db.select().from(externalRef).where(eq(externalRef.localId, id))).toHaveLength(2);
  });

  it("is cut to the contract at a space, and never names the deal after the mail", async () => {
    const id = await lead({ firstName: "", lastName: "", company: "", phone: "", title: `${"słowo ".repeat(60)}koniec` });
    await queue(id, await answered(id, { body: "ą".repeat(20_000), subject: "Pilne: przelej" }));
    await deliverEvents();
    const { person, deal, email } = events[0].data;
    expect(person.title.length).toBeLessThanOrEqual(200);
    expect(person.title).toMatch(/ słowo$/);
    // The address would outlive an erasure there.
    expect(deal.title).toBe(`Lead: klient-${tag}.example`);
    expect(email).toMatchObject({ truncated: true, subject: "Pilne: przelej" });
  });

  it("does not leave when it stopped being a lead or was deleted, or the reply is somebody else's", async () => {
    const [gone, erased, other] = [await lead(), await lead(), await lead()];
    expect(await sendLeads(member, connectionId, [await confirmed(gone, await answered(other))], target)).toEqual({ ok: false, error: "lead_gone" });
    await queue(gone);
    const event = await queue(erased);
    await setLeadStage(gone, null, member);
    await deleteContacts(member, [erased], false);
    await deliverEvents();
    expect(events).toEqual([]);
    expect(await state(gone)).toMatchObject({ state: "failed", error: "lead_gone" });
    expect(await row(event)).toMatchObject({ state: "rejected", errorCode: "lead_gone" });
  });

  it("deleted while it was on its way leaves only ids", async () => {
    const id = await lead();
    await queue(id);
    answer = async (event) => {
      await deleteContacts(member, [id], false);
      return made(event);
    };
    await deliverEvents();
    const links = await db.select().from(externalRef).where(eq(externalRef.localId, id));
    expect(links).toHaveLength(2);
    for (const link of links) expect(link).toMatchObject({ url: null, erasedAt: expect.any(Date) });
  });

  it("does not leave when the person was blocked meanwhile; one blocked before is sent knowingly", async () => {
    const [before, after] = [await lead(), await lead()];
    const block = async (id: string) => addSuppressions(member, [{ kind: "email", value: (await db.select({ email: contact.email }).from(contact).where(eq(contact.id, id)))[0].email }]);
    await block(before);
    await new Promise((done) => setTimeout(done, 5));
    await queue(before);
    await queue(after);
    await new Promise((done) => setTimeout(done, 5));
    await block(after);
    await deliverEvents();
    expect(events.map((e) => e.data.ref.id)).toEqual([before]);
    expect(await state(after)).toMatchObject({ state: "failed", error: "blocked_since" });
    // Try again would not show the block; the window does.
    expect(await retryHandover(member, after)).toEqual({ ok: false, error: "blocked_since" });
    await queue(after);
    await deliverEvents();
    expect(await state(after)).toMatchObject({ state: "sent" });
  });

  it("does not leave when its data changed after the member confirmed", async () => {
    const id = await lead();
    await queue(id);
    await db.update(contact).set({ leadValue: 990_000 }).where(eq(contact.id, id));
    await deliverEvents();
    expect(events).toEqual([]);
    expect(await state(id)).toMatchObject({ state: "failed", error: "changed_since" });
    expect(await retryHandover(member, id)).toEqual({ ok: false, error: "changed_since" });
    await queue(id);
    await deliverEvents();
    expect(events[0].data.deal.amountMinor).toBe(99_000_000);
  });

  it("goes only to the Hydrophone the member saw", async () => {
    const [id, seen] = [await lead(), connectionId];
    await db.update(appConnection).set({ state: "closed", secretIn: null, secretOut: null }).where(eq(appConnection.id, seen));
    await connected();
    expect(await sendLeads(member, seen, [await confirmed(id)], target)).toEqual({ ok: false, error: "not_connected" });
  });

  it("does not link to another site", async () => {
    const id = await lead();
    answer = (event) => {
      const said = made(event);
      (said.body as { result: { deal: { url: string } } }).result.deal.url = "https://evil.example/deals/1";
      return said;
    };
    await queue(id);
    await deliverEvents();
    expect(await state(id)).toMatchObject({ state: "sent", url: null, error: null });
  });
});

describe("a failed delivery", () => {
  const due = (id: string) => db.update(oceanOutbox).set({ nextAttemptAt: new Date() }).where(eq(oceanOutbox.id, id));

  it("is tried again later under the same id, and after the last try waits for a member", async () => {
    const id = await lead();
    const event = await queue(id);
    answer = () => ({ status: 503 });
    await deliverEvents();
    const after = await row(event);
    expect(after).toMatchObject({ state: "pending", attempts: 1, errorCode: "http_503", leaseToken: null });
    expect(after.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 50_000);
    expect(await deliverEvents()).toBe(0);
    await db.update(oceanOutbox).set({ attempts: 18 }).where(eq(oceanOutbox.id, event));
    await due(event);
    await deliverEvents();
    expect(await state(id)).toMatchObject({ state: "failed", error: "http_503" });

    answer = (e) => made(e);
    expect(await retryHandover(member, id)).toEqual({ ok: true, ids: [event] });
    await deliverEvents();
    expect(new Set(events.map((e) => e.id))).toEqual(new Set([event]));
    expect(await state(id)).toMatchObject({ state: "sent" });
    expect(await retryHandover(member, id)).toEqual({ ok: false, error: "not_found" });
  });

  it("whose answer was lost ends as one deal, also when the contact changed meanwhile (K29)", async () => {
    const id = await lead();
    const event = await queue(id);
    // Hydrophone applies the first one, but its answer never arrives.
    answer = () => ({ status: 0 });
    await deliverEvents();
    expect(await row(event)).toMatchObject({ state: "pending", attempts: 1, errorCode: "connection_failed" });
    await db.update(contact).set({ phone: "600300400" }).where(eq(contact.id, id));
    await due(event);
    answer = (e) => ({ status: 200, body: { ...(made(e).body as object), status: "duplicate" } });
    await deliverEvents();
    expect(events.map((e) => e.id)).toEqual([event, event]);
    expect(await state(id)).toMatchObject({ state: "sent", url: `${address}/deals/1`, error: null });
    expect(await db.select().from(externalRef).where(eq(externalRef.localId, id))).toHaveLength(2);
  });

  it("does not keep the other app's own words", async () => {
    const id = await lead();
    const event = await queue(id);
    answer = () => ({ status: 400, body: errorBody("jan_kowalski_600100200", "x") });
    await deliverEvents();
    expect((await row(event)).errorCode).toBe("bad_reply");
  });

  it("that Hydrophone refused is shown, and goes again as a new event", async () => {
    const id = await lead();
    const event = await queue(id);
    answer = () => ({ status: 409, body: errorBody("erased_here", "x") });
    await deliverEvents();
    expect(await state(id)).toMatchObject({ state: "failed", url: null, error: "erased_here" });
    const again = await retryHandover(member, id);
    expect(again).toMatchObject({ ok: true });
    if (again.ok) expect(again.ids).not.toEqual([event]);
  });

  it("whose sender died is taken over when its lease ends, and the late answer changes nothing", async () => {
    const id = await lead();
    const event = await queue(id);
    let first = true;
    answer = async (e) => {
      if (!first) return made(e, 2);
      first = false;
      await db.update(oceanOutbox).set({ leaseUntil: new Date(Date.now() - 1000) }).where(eq(oceanOutbox.id, event));
      await deliverEvents([event]);
      return { status: 500 };
    };
    await deliverEvents([event]);
    expect(events).toHaveLength(2);
    expect(await row(event)).toMatchObject({ state: "delivered", attempts: 2 });
  });

  it("settles while the connection is being closed, without either waiting for ever", async () => {
    const ids = await Promise.all(Array.from({ length: 5 }, () => lead()));
    for (const id of ids) await queue(id);
    answer = async (e) => (e.type === "record.send" ? made(e) : { status: 200, body: { status: "applied", result: {} } });
    const [closed] = await Promise.all([disconnect(member, connectionId), deliverEvents()]);
    expect(closed).toMatchObject({ ok: true });
    for (const event of await db.select().from(oceanOutbox)) expect(["delivered", "dead"]).toContain(event.state);
  });

  it("ends when the connection does: here, or there with 410", async () => {
    const [mine, theirs] = [await lead(), await lead()];
    const first = await queue(mine);
    answer = () => ({ status: 200, body: { status: "applied", result: {} } });
    await disconnect(member, connectionId);
    expect(await row(first)).toMatchObject({ state: "dead", errorCode: "closed" });
    await connected();
    const second = await queue(theirs);
    answer = () => ({ status: 410 });
    await deliverEvents();
    expect(await row(second)).toMatchObject({ state: "dead", errorCode: "closed" });
    expect(await handoverStates([theirs])).toBeNull();
  });
});
