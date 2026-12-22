import { randomBytes, randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { appConnection, campaignContact, contact, externalRef, leadEvent, oceanInbox, oceanOutbox } from "@/db/schema";
import { audienceOptions, audienceSize, createCampaign, saveAudience } from "@/lib/campaigns";
import { addToList, createContact, createList, deleteContacts } from "@/lib/contacts";
import { advanceLead, setLeadDetails, setLeadStage } from "@/lib/crm";
import { db } from "@/lib/db";
import { inTalksSql } from "@/lib/deals";
import { buildEvent, CONNECTION_HEADER, type EventData } from "@/lib/ocean/contract";
import { newSecret, signedHeaders } from "@/lib/ocean/signature";
import { encryptSecret } from "@/lib/secrets";
import { createMember } from "@/lib/team";

vi.hoisted(() => {
  process.env.OCEAN_TEST_HOSTS = "127.0.0.1";
});
const { saveSettings } = await import("./connections");
const { handleEvent } = await import("./events");
const { handoverStates } = await import("./handover");

const tag = randomBytes(4).toString("hex");
const secret = newSecret();
const base = "https://crm.example.com";
let member = "";
let connectionId = "";
type Status = EventData<"record.status">;

const connected = async (app: "hydrophone" | "adtsunami" = "hydrophone") => {
  const id = randomUUID();
  const seal = (field: string) => encryptSecret(secret, `app_connection:${id}:${field}`);
  await db.insert(appConnection).values({ id, app, baseUrl: base, state: "active", secretOut: seal("secret_out"), secretIn: seal("secret_in"), createdById: member, activatedAt: new Date() });
  return id;
};
const lead = async () => {
  const saved = await createContact(member, { email: `s${randomBytes(4).toString("hex")}@klient-${tag}.example`, firstName: "Łucja", lastName: "", company: "", phone: "" }, async (d) => new Map([...d].map((x) => [x, true])));
  if (!saved.ok) throw new Error(saved.error);
  await setLeadStage(saved.id, "new", member);
  return saved.id;
};
/** A lead Hydrophone has a deal for. */
const sent = async () => {
  const id = await lead();
  await db.insert(externalRef).values({ connectionId, remoteType: "deal", remoteId: `deal-${id}`, localType: "contact", localId: id, url: `${base}/deals/1` });
  return id;
};
const at = (minutes: number) => new Date(Date.UTC(2027, 0, 1, 12, minutes)).toISOString();
const tell = async (id: string, change: Partial<Status> = {}, { eventId = randomUUID(), via = connectionId, origin = "hydrophone" as "hydrophone" | "adtsunami" } = {}) => {
  const data: Status = { ref: { type: "contact", id }, deal: { id: `deal-${id}`, url: `${base}/deals/1` }, stage: { id: "s1", name: "Negocjacje" }, state: "open", amountMinor: null, currency: null, changedAt: at(0), ...change };
  const event = buildEvent({ id: eventId, type: "record.status", origin, actor: null, occurredAt: new Date(), data });
  if (!event.ok) throw new Error(event.error);
  const response = await handleEvent(new Request("http://localhost/api/v1/connections/events", { method: "POST", headers: { ...signedHeaders(secret, eventId, event.body), [CONNECTION_HEADER]: via }, body: event.body }));
  const body = await response.json();
  return body.status ?? body.error.code;
};
const now = async (id: string) => {
  const [row] = await db.select({ stage: contact.leadStatus, value: contact.leadValue }).from(contact).where(eq(contact.id, id));
  return row;
};
const clear = async () => {
  await db.delete(externalRef);
  await db.delete(oceanOutbox);
  await db.delete(appConnection);
};

beforeAll(async () => {
  const created = await createMember(`status.${tag}@db-test.example`, "Stefan", `pass-${randomBytes(12).toString("hex")}`);
  if (!created.ok) throw new Error(created.error);
  member = created.userId;
});
beforeEach(async () => {
  await clear();
  connectionId = await connected();
});
afterAll(async () => {
  await clear();
  await db.$client.end();
});

it("a lead that was lost here before it was sent gets no cold mail while Hydrophone has said nothing", async () => {
  const id = await sent();
  await db.update(contact).set({ leadStatus: "lost" }).where(eq(contact.id, id));
  const talks = async () => (await db.select({ yes: inTalksSql }).from(contact).where(eq(contact.id, id)))[0].yes;
  expect(await talks()).toBe(true);
  await tell(id, { state: "lost" });
  expect(await talks()).toBe(false);
});

describe("a status from Hydrophone", () => {
  it("wins or loses the lead with its amount, as a change of the connection", async () => {
    const id = await sent();
    expect(await tell(id, { state: "won", amountMinor: 1_234_550, currency: "PLN" })).toBe("applied");
    expect(await now(id)).toEqual({ stage: "won", value: 12_346 });
    const [event] = await db.select().from(leadEvent).where(eq(leadEvent.contactId, id)).orderBy(desc(leadEvent.createdAt)).limit(1);
    expect(event).toMatchObject({ toStage: "won", actorId: null, originKind: "connection", originName: "Hydrophone" });
    expect(await tell(id, { state: "lost", changedAt: at(1) })).toBe("applied");
    expect(await now(id)).toEqual({ stage: "lost", value: null });
  });

  it.each([
    ["EUR", 1_500_000],
    ["USD", 99],
    ["JPY", 5000],
  ])("in %s shows the amount and leaves it out of the sums", async (currency, amountMinor) => {
    const id = await sent();
    await tell(id, { amountMinor, currency });
    expect((await now(id)).value).toBeNull();
    expect((await handoverStates([id]))?.get(id)).toMatchObject({ managed: true, deal: { stage: { name: "Negocjacje" }, state: "open", amountMinor, currency } });
  });

  it("follows the card for open stages, and without a word on it changes nothing", async () => {
    const id = await sent();
    await tell(id);
    expect((await now(id)).stage).toBe("new");
    await saveSettings(member, connectionId, { stages: { s1: "proposal" } });
    await tell(id, { changedAt: at(1) });
    expect((await now(id)).stage).toBe("proposal");
  });

  it("takes back a win", async () => {
    const id = await sent();
    await tell(id, { state: "won", amountMinor: 100_000, currency: "PLN" });
    await tell(id, { state: "open", amountMinor: 100_000, currency: "PLN", changedAt: at(1) });
    expect(await now(id)).toEqual({ stage: "in_progress", value: 1000 });
  });

  it("older than the last one, or told again, changes nothing", async () => {
    const id = await sent();
    const eventId = randomUUID();
    await tell(id, { state: "won", changedAt: at(5) }, { eventId });
    expect(await tell(id, { state: "lost", changedAt: at(4) })).toBe("applied");
    expect((await now(id)).stage).toBe("won");
    // The same event again is known by its id, whatever it carries (K29).
    expect(await tell(id, { state: "lost", changedAt: at(9) }, { eventId })).toBe("duplicate");
    expect((await now(id)).stage).toBe("won");
    const both = await Promise.all([tell(id, { state: "lost", changedAt: at(6) }), tell(id, { state: "open", changedAt: at(7) })]);
    expect(both).toEqual(["applied", "applied"]);
    expect((await now(id)).stage).toBe("in_progress");
    // Nothing about the person is kept with the event.
    expect((await db.select().from(oceanInbox).where(eq(oceanInbox.sourceId, connectionId))).every((row) => JSON.stringify(row.result) === "{}")).toBe(true);
  });

  it("about somebody else's record, an erased person or from another app is refused", async () => {
    const [id, stranger] = [await sent(), await lead()];
    expect(await tell(stranger)).toBe("not_found");
    expect(await tell(stranger, { deal: { id: `deal-${id}`, url: base } })).toBe("not_found");
    expect(await tell(randomUUID())).toBe("not_found");
    expect(await tell("x")).toBe("not_found");
    await deleteContacts(member, [id], false);
    expect(await tell(id)).toBe("erased_here");
    expect(await tell(await sent(), {}, { via: await connected("adtsunami"), origin: "adtsunami" })).toBe("unsupported");
  });

  it("makes the link when the answer to the lead was lost", async () => {
    const id = await lead();
    await db.insert(oceanOutbox).values({ connectionId, type: "record.send", subjectType: "contact", subjectId: id, origin: "mailocean", occurredAt: new Date(), nextAttemptAt: new Date(Date.now() + 60_000), attempts: 1 });
    expect(await tell(id, { deal: { id: `deal-${id}`, url: "https://evil.example/x" } })).toBe("applied");
    expect((await handoverStates([id]))?.get(id)).toMatchObject({ managed: true, url: null });
    // Also when the apps were paired again in between.
    const other = await lead();
    await db.insert(oceanOutbox).values({ connectionId, type: "record.send", subjectType: "contact", subjectId: other, origin: "mailocean", occurredAt: new Date(), nextAttemptAt: new Date(), attempts: 1, state: "dead" });
    await db.update(appConnection).set({ state: "closed", secretIn: null, secretOut: null }).where(eq(appConnection.id, connectionId));
    connectionId = await connected();
    expect(await tell(other)).toBe("applied");
  });
});

describe("a lead in Hydrophone", () => {
  it("keeps its stage and value from members, automation and API until the apps are disconnected", async () => {
    const id = await sent();
    const refused = { ok: false, error: "managed_elsewhere" };
    const api = { kind: "api_key", id: randomUUID(), name: "Zapier" } as const;
    expect(await setLeadStage(id, "won", member)).toEqual(refused);
    expect(await setLeadStage(id, null, member)).toEqual(refused);
    expect(await setLeadDetails(id, { value: 5 }, member)).toEqual(refused);
    expect(await setLeadDetails(id, { ownerId: member }, api)).toEqual(refused);
    expect(await setLeadDetails(id, { ownerId: member }, { ...api, kind: "mcp", approvedBy: member })).toEqual(refused);
    expect(await advanceLead(id, "new", "in_progress", null)).toBe(false);
    expect(await now(id)).toEqual({ stage: "new", value: null });
    // Who looks after it here is still the team's choice.
    expect(await setLeadDetails(id, { ownerId: member, value: null }, member)).toEqual({ ok: true });
    await db.update(appConnection).set({ state: "closed", secretIn: null, secretOut: null }).where(eq(appConnection.id, connectionId));
    expect(await tell(id, { state: "lost" })).toBe("closed");
    expect(await setLeadStage(id, "won", member)).toEqual({ ok: true });
  });

  it("gets no cold mail while the deal is open or won, and a lost one starts nothing again", async () => {
    const id = await sent();
    const list = await createList(member, `Status ${tag}`);
    const campaign = await createCampaign(member, `Status ${tag}`, null);
    const next = await createCampaign(member, `Status next ${tag}`, null);
    if (!list.ok || !campaign.ok || !next.ok) throw new Error("setup");
    await addToList(list.id, [id]);
    for (const c of [campaign, next]) await saveAudience(c.id, [list.id], []);
    await db.insert(campaignContact).values({ campaignId: campaign.id, contactId: id });
    const enrolment = async () => (await db.select().from(campaignContact).where(and(eq(campaignContact.contactId, id), eq(campaignContact.campaignId, campaign.id))))[0];
    // Just sent, before the first status.
    expect(await audienceSize(next.id)).toBe(0);
    await tell(id);
    expect(await enrolment()).toMatchObject({ status: "stopped", stopReason: "crm" });
    await tell(id, { state: "lost", changedAt: at(1) });
    expect(await enrolment()).toMatchObject({ status: "stopped", stopReason: "crm" });
    expect(await audienceSize(next.id)).toBe(1);
    await tell(id, { state: "won", changedAt: at(2) });
    expect(await audienceSize(next.id)).toBe(0);
    expect((await audienceOptions()).lists.find((l) => l.id === list.id)?.size).toBe(0);
    // Disconnecting lets nobody back in; the member who takes the lead over says when it is lost.
    await db.update(appConnection).set({ state: "closed", secretIn: null, secretOut: null }).where(eq(appConnection.id, connectionId));
    expect(await audienceSize(next.id)).toBe(0);
    await setLeadStage(id, "lost", member);
    expect(await audienceSize(next.id)).toBe(1);
  });
});
