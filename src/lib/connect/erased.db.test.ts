import { randomBytes, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { appConnection, contact, externalRef, oceanOutbox, oceanProposal } from "@/db/schema";
import { createContact, deleteContacts } from "@/lib/contacts";
import { setLeadStage } from "@/lib/crm";
import { db } from "@/lib/db";
import { approveProposal, listDecisions, rejectProposal } from "@/lib/decisions";
import { buildEvent, CONNECTION_HEADER, type EventData } from "@/lib/ocean/contract";
import { newSecret, signedHeaders } from "@/lib/ocean/signature";
import { encryptSecret } from "@/lib/secrets";
import { createMember } from "@/lib/team";
import { recordErased } from "./erased";
import { handleEvent } from "./events";
import { handoverStates } from "./handover";

const tag = randomBytes(4).toString("hex");
const secret = newSecret();
let member = "";
let hydrophone = "";
type Erased = EventData<"record.erased">;

const connected = async (app: "hydrophone" | "adtsunami", state: "active" | "closed" = "active") => {
  const id = randomUUID();
  const seal = (field: string) => encryptSecret(secret, `app_connection:${id}:${field}`);
  await db.insert(appConnection).values({ id, app, baseUrl: `https://${app}.example.com`, state, secretOut: seal("secret_out"), secretIn: seal("secret_in"), createdById: member, activatedAt: new Date() });
  return id;
};
const lead = async () => {
  const saved = await createContact(member, { email: `u${randomBytes(4).toString("hex")}@klient-${tag}.example`, firstName: "Łucja", lastName: `Z${tag}` }, async (d) => new Map([...d].map((x) => [x, true])));
  if (!saved.ok) throw new Error(saved.error);
  await setLeadStage(saved.id, "new", member);
  return saved.id;
};
const link = (connectionId: string, remoteType: string, localId: string) => db.insert(externalRef).values({ connectionId, remoteType, remoteId: `${remoteType}-${localId}`, localType: "contact", localId, url: "https://x.example/1" });
/** A lead Hydrophone has a person and a deal for. */
const sent = async () => {
  const id = await lead();
  await link(hydrophone, "person", id);
  await link(hydrophone, "deal", id);
  return id;
};
const tell = async (scope: Erased["scope"], ref: Erased["ref"], peer: Erased["peer"] = null, { eventId = randomUUID(), via = hydrophone, origin = "hydrophone" as "hydrophone" | "adtsunami" } = {}) => {
  const event = buildEvent({ id: eventId, type: "record.erased", origin, actor: null, occurredAt: new Date(), data: { scope, ref, peer } });
  if (!event.ok) throw new Error(event.error);
  const response = await handleEvent(new Request("http://localhost/api/v1/connections/events", { method: "POST", headers: { ...signedHeaders(secret, eventId, event.body), [CONNECTION_HEADER]: via }, body: event.body }));
  const body = await response.json();
  return body.status ?? body.error.code;
};
const notices = (id: string) => db.select().from(oceanOutbox).where(and(eq(oceanOutbox.subjectId, id), eq(oceanOutbox.type, "record.erased")));
const waiting = async (id: string) => (await listDecisions()).items.filter((d) => d.contact.id === id);
const exists = async (id: string) => (await db.select({ id: contact.id }).from(contact).where(eq(contact.id, id))).length === 1;
const clear = async () => {
  await db.delete(oceanProposal);
  await db.delete(externalRef);
  await db.delete(appConnection);
};

beforeAll(async () => {
  const created = await createMember(`erased.${tag}@db-test.example`, "Edyta", `pass-${randomBytes(12).toString("hex")}`);
  if (!created.ok) throw new Error(created.error);
  member = created.userId;
});
beforeEach(async () => {
  await clear();
  hydrophone = await connected("hydrophone");
});
afterAll(async () => {
  await clear();
  await db.$client.end();
});

describe("a contact deleted here", () => {
  it("is announced once to each app that knows it, with ids only", async () => {
    const [id, stranger, adtsunami] = [await sent(), await lead(), await connected("adtsunami")];
    await link(adtsunami, "lead", id);
    await deleteContacts(member, [id, stranger], false);
    const rows = await notices(id);
    expect(rows.map((r) => [r.connectionId, r.params, r.state, r.actorId]).sort()).toEqual([[hydrophone, { peer: { type: "person", id: `person-${id}` } }, "pending", member], [adtsunami, { peer: { type: "lead", id: `lead-${id}` } }, "pending", member]].sort());
    expect(await recordErased.content(rows[0])).toEqual({ ok: true, data: { scope: "person", ref: { type: "contact", id }, peer: rows[0].params.peer } });
    // The worker compares these with its own clock.
    for (const row of rows) expect(Math.abs(row.nextAttemptAt.getTime() - Date.now())).toBeLessThan(60_000);
    expect(await notices(stranger)).toEqual([]);
  });

  it("is announced without the other app's id when a hand-over never got its answer, and to nobody once disconnected", async () => {
    const id = await lead();
    await db.insert(oceanOutbox).values({ connectionId: hydrophone, type: "record.send", subjectType: "contact", subjectId: id, origin: "mailocean", occurredAt: new Date(), nextAttemptAt: new Date(), attempts: 2, state: "dead" });
    const away = await sent();
    await deleteContacts(member, [id], false);
    const [row, ...more] = await notices(id);
    expect([row.params, more]).toEqual([{ peer: null }, []]);
    // After an attempt that may still be under way.
    expect(row.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 60_000);
    await db.update(appConnection).set({ state: "closed", secretIn: null, secretOut: null }).where(eq(appConnection.id, hydrophone));
    await deleteContacts(member, [away], false);
    expect(await notices(away)).toEqual([]);
  });
});

describe("a person deleted in Hydrophone", () => {
  it("stays here until a member decides, and one decision waits however often it is told", async () => {
    const [id, eventId] = [await sent(), randomUUID()];
    const ref = { type: "person" as const, id: `person-${id}` };
    expect(await tell("person", ref, { type: "contact", id }, { eventId })).toBe("applied");
    expect(await tell("person", ref, { type: "contact", id }, { eventId })).toBe("duplicate");
    expect(await tell("person", ref)).toBe("applied");
    expect(await exists(id)).toBe(true);
    const [item, ...more] = await waiting(id);
    expect([item.from, item.wish, more]).toEqual(["Hydrophone", { kind: "erasure" }, []]);
    // Its stage is the team's again.
    expect(await setLeadStage(id, "won", member)).toEqual({ ok: true });
    expect((await handoverStates([id]))?.get(id)).toMatchObject({ managed: false, gone: true, url: null });
  });

  it("is deleted here on approval, which tells the other apps but not the one that began", async () => {
    const [id, adtsunami] = [await sent(), await connected("adtsunami")];
    await link(adtsunami, "lead", id);
    await tell("person", { type: "person", id: `person-${id}` });
    const [item] = await waiting(id);
    expect(await approveProposal(member, item.id, item.version)).toEqual({ ok: true });
    expect(await exists(id)).toBe(false);
    expect((await notices(id)).map((r) => r.connectionId)).toEqual([adtsunami]);
    expect((await db.select().from(oceanProposal).where(eq(oceanProposal.id, item.id)))[0]).toMatchObject({ state: "approved", decidedById: member });
    expect(await approveProposal(member, item.id, item.version)).toEqual({ ok: false, error: "already_decided" });
  });

  it("stays for good when a member keeps it", async () => {
    const id = await sent();
    await tell("person", { type: "person", id: `person-${id}` });
    const [item] = await waiting(id);
    expect(await rejectProposal(member, item.id)).toEqual({ ok: true });
    expect([await exists(id), await waiting(id), await notices(id)]).toEqual([true, [], []]);
  });

  it("that is not linked, or already deleted here, asks nothing", async () => {
    const [stranger, id] = [await lead(), await sent()];
    expect(await tell("person", { type: "person", id: "p-unknown" }, { type: "contact", id: stranger })).toBe("applied");
    expect(await waiting(stranger)).toEqual([]);
    await deleteContacts(member, [id], false);
    expect(await tell("person", { type: "person", id: `person-${id}` })).toBe("applied");
    expect((await db.select().from(oceanProposal)).length).toBe(0);
    expect(await tell("person", { type: "deal", id: `deal-${id}` })).toBe("invalid");
  });
});

it("a deal deleted in Hydrophone gives the stage back and asks nothing", async () => {
  const id = await sent();
  expect(await setLeadStage(id, "won", member)).toEqual({ ok: false, error: "managed_elsewhere" });
  expect(await tell("deal", { type: "deal", id: `deal-${id}` }, { type: "contact", id })).toBe("applied");
  expect(await setLeadStage(id, "meeting", member)).toEqual({ ok: true });
  expect(await waiting(id)).toEqual([]);
  expect((await handoverStates([id]))?.get(id)).toMatchObject({ managed: false, gone: true });
  // The person is still there: deleting it here is still told.
  await deleteContacts(member, [id], false);
  expect(await notices(id)).toHaveLength(1);
});

it("a lead deleted in ADTsunami asks about the contact it became", async () => {
  const [id, adtsunami] = [await lead(), await connected("adtsunami")];
  await link(adtsunami, "lead", id);
  expect(await tell("person", { type: "lead", id: `lead-${id}` }, { type: "contact", id }, { via: adtsunami, origin: "adtsunami" })).toBe("applied");
  expect((await waiting(id)).map((d) => d.from)).toEqual(["ADTsunami"]);
});
