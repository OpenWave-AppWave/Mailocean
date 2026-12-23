import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { appConnection, campaign, campaignContact, contact, contactList, contactListMember, externalRef, oceanProposal, personalization, suppression } from "@/db/schema";
import { audienceSize, createCampaign, getCampaign, getReadiness, listCampaigns, saveSequence } from "@/lib/campaigns";
import { addSuppressions, createContact, deleteContacts } from "@/lib/contacts";
import { db } from "@/lib/db";
import { buildEvent, CONNECTION_HEADER, type EventData } from "@/lib/ocean/contract";
import { newSecret, signedHeaders } from "@/lib/ocean/signature";
import { encryptSecret } from "@/lib/secrets";
import { personalizeTick, requestLines } from "@/lib/personalization";
import { createMember } from "@/lib/team";

vi.mock("@/lib/email-check", async (original) => ({ ...(await original<object>()), checkDomains: async (domains: Iterable<string>) => new Map([...domains].map((d) => [d, !d.startsWith("nomail")])) }));
const { saveSettings } = await import("./connections");
const { enrolmentBasis } = await import("./enroll");
const { handleEvent } = await import("./events");

const tag = randomBytes(4).toString("hex");
const secret = newSecret();
let member = "";
let connectionId = "";
let campaignId = "";
type Enroll = EventData<"campaign.enroll">;

const connected = async (app: "hydrophone" | "adtsunami" = "adtsunami") => {
  const id = randomUUID();
  const seal = (field: string) => encryptSecret(secret, `app_connection:${id}:${field}`);
  await db.insert(appConnection).values({ id, app, baseUrl: `https://${app}.example.com`, state: "active", secretOut: seal("secret_out"), secretIn: seal("secret_in"), createdById: member, activatedAt: new Date() });
  return id;
};
const send = async (type: "campaign.enroll" | "options.get" | "record.erased", data: object, { eventId = randomUUID(), via = connectionId, origin = "adtsunami" as "adtsunami" | "hydrophone", by = "ada@agencja.example" } = {}) => {
  const event = buildEvent({ id: eventId, type, origin, actor: { name: "Ada Reklama", email: by }, occurredAt: new Date(), data: data as never });
  if (!event.ok) throw new Error(event.error);
  const response = await handleEvent(new Request("http://localhost/api/v1/connections/events", { method: "POST", headers: { ...signedHeaders(secret, eventId, event.body), [CONNECTION_HEADER]: via }, body: event.body }));
  return response.json();
};
const address = () => `e${randomBytes(4).toString("hex")}@klient-${tag}.example`;
const enroll = (change: Partial<Enroll> = {}, person: Partial<Enroll["person"]> = {}, options = {}) =>
  send("campaign.enroll", { ref: { type: "lead", id: randomUUID() }, url: "https://ads.example.com/leads/1", person: { name: "Łucja Maria Wrońska", email: address(), phone: "+48 600 100 200", company: "Ogrody", ...person }, campaignId, expectedState: "draft", consents: [], basis: { confirmed: true, confirmedAt: "2026-12-20T10:00:00.000Z" }, ...change } satisfies Enroll, options);
const newCampaign = async (body = "Dzień dobry") => {
  const made = await createCampaign(member, `Zapis ${randomUUID()}`, null);
  if (!made.ok) throw new Error(made.error);
  const step = (await getCampaign(made.id))?.steps[0];
  await saveSequence(made.id, [{ id: step?.id, delayDays: 0, variants: [{ id: step?.variants[0].id, subject: "Pytanie", body }] }]);
  return made.id;
};
const byEmail = async (email: string) => (await db.select().from(contact).where(eq(contact.email, email)))[0];
const enrolments = (contactId: string) => db.select().from(campaignContact).where(eq(campaignContact.contactId, contactId));
const clear = async () => {
  await db.delete(externalRef);
  await db.delete(appConnection);
};

beforeAll(async () => {
  const created = await createMember(`enroll.${tag}@db-test.example`, "Edyta", `pass-${randomBytes(12).toString("hex")}`);
  if (!created.ok) throw new Error(created.error);
  member = created.userId;
});
beforeEach(async () => {
  await clear();
  connectionId = await connected();
  await saveSettings(member, connectionId, { acceptPeople: true });
  campaignId = await newCampaign();
});
afterAll(async () => {
  await clear();
  await db.$client.end();
});

describe("a person from ADTsunami", () => {
  it("is not taken when nobody answers for the basis", async () => {
    const email = address();
    expect(await enroll({}, { email }, { by: "\u200b" })).toMatchObject({ error: { code: "invalid" } });
    expect(await byEmail(email)).toBeUndefined();
  });

  it("joins only the chosen campaign, once, with who confirmed the basis and when", async () => {
    const [email, ref] = [address(), { type: "lead" as const, id: randomUUID() }];
    const first = await enroll({ ref }, { email: email.toUpperCase() });
    const person = await byEmail(email);
    expect(first).toEqual({ status: "applied", result: { contact: { id: person.id, url: expect.stringMatching(new RegExp(`/contacts/${person.id}$`)) }, outcome: "enrolled", campaignState: "draft" } });
    expect(person).toMatchObject({ firstName: "Łucja", lastName: "Maria Wrońska", company: "Ogrody", emailStatus: "valid", createdById: null, originKind: "connection", originName: "ADTsunami" });
    expect(await enrolments(person.id)).toMatchObject([{ campaignId, status: "active", originName: "ADTsunami" }]);
    expect(await enrolmentBasis(person.id)).toMatchObject([{ app: "ADTsunami", by: "Ada Reklama <ada@agencja.example>", at: new Date("2026-12-20T10:00:00.000Z") }]);
    // On no list: this campaign counts the person, no other can pick them up.
    expect(await audienceSize(campaignId)).toBe(1);
    expect((await listCampaigns()).find((c) => c.id === campaignId)?.audience).toBe(1);
    expect(await db.select().from(contactListMember).where(eq(contactListMember.contactId, person.id))).toEqual([]);
    expect((await enroll({ ref }, { email })).result.outcome).toBe("already_enrolled");
    expect((await db.select().from(campaign).where(eq(campaign.id, campaignId)))[0].status).toBe("draft");
  });

  it("is the same person, and blocked, however the domain is written", async () => {
    const [polish, ref] = [`żółw-${randomUUID()}.pl`, () => ({ type: "lead" as const, id: randomUUID() })];
    const ascii = new URL(`http://${polish}`).hostname;
    expect(await enroll({ ref: ref() }, { email: `jan@${polish}` })).toMatchObject({ status: "applied" });
    expect(await byEmail(`jan@${ascii}`)).toBeDefined();
    await db.insert(suppression).values({ kind: "domain", value: ascii });
    expect(await enroll({ ref: ref() }, { email: `ola@${polish}` })).toMatchObject({ error: { code: "suppressed" } });
  });

  it("whose address was changed there is, once erased there, a question about both contacts", async () => {
    const [before, after, ref] = [address(), address(), { type: "lead" as const, id: randomUUID() }];
    await enroll({ ref }, { email: before });
    await enroll({ ref }, { email: after });
    await enroll({ ref }, { email: after });
    await send("record.erased", { scope: "person", ref, peer: null });
    const ids = [(await byEmail(before)).id, (await byEmail(after)).id];
    const asked = await db.select({ id: oceanProposal.subjectId }).from(oceanProposal).where(and(eq(oceanProposal.kind, "erasure"), inArray(oceanProposal.subjectId, ids)));
    expect(asked.map((a) => a.id).sort()).toEqual(ids.sort());
  });

  it("whose present contact was deleted here is, once erased there, still a question about the former one", async () => {
    const [before, after, ref] = [address(), address(), { type: "lead" as const, id: randomUUID() }];
    await enroll({ ref }, { email: before });
    await enroll({ ref }, { email: after });
    await deleteContacts(member, [(await byEmail(after)).id], false);
    for (let i = 0; i < 2; i++) await send("record.erased", { scope: "person", ref, peer: null });
    const asked = await db.select({ id: oceanProposal.subjectId }).from(oceanProposal).where(and(eq(oceanProposal.kind, "erasure"), eq(oceanProposal.subjectId, (await byEmail(before)).id)));
    expect(asked).toHaveLength(1);
  });

  it("told twice under one id is one enrolment", async () => {
    const [eventId, email] = [randomUUID(), address()];
    const both = await Promise.all([enroll({}, { email }, { eventId }), enroll({}, { email }, { eventId })]);
    expect(both.map((r) => r.status).sort()).toEqual(["applied", "duplicate"]);
    expect(await enrolments((await byEmail(email)).id)).toHaveLength(1);
  });

  it("can be all a campaign has: it is ready for a member to start", async () => {
    await enroll();
    expect((await getReadiness(campaignId))?.items).toContainEqual(expect.objectContaining({ key: "audience", ok: true }));
  });

  it("on a list of the campaign keeps the basis too", async () => {
    const email = address();
    const [list] = await db.insert(contactList).values({ name: `L ${randomUUID()}`, createdById: member }).returning({ id: contactList.id });
    const saved = await createContact(member, { email, listIds: [list.id] }, async (d) => new Map([...d].map((x) => [x, true])));
    if (!saved.ok) throw new Error(saved.error);
    await db.insert(campaignContact).values({ campaignId, contactId: saved.id });
    expect((await enroll({}, { email })).result.outcome).toBe("already_enrolled");
    expect(await enrolmentBasis(saved.id)).toMatchObject([{ app: "ADTsunami", by: "Ada Reklama <ada@agencja.example>" }]);
  });

  it("we know already keeps what members wrote, also in the middle of another sequence", async () => {
    const email = address();
    const saved = await createContact(member, { email, firstName: "Lucyna" }, async (d) => new Map([...d].map((x) => [x, true])));
    if (!saved.ok) throw new Error(saved.error);
    await db.insert(campaignContact).values({ campaignId: await newCampaign(), contactId: saved.id });
    expect((await enroll({}, { email })).result.outcome).toBe("enrolled");
    expect(await byEmail(email)).toMatchObject({ firstName: "Lucyna", lastName: null, company: null });
    expect(await enrolments(saved.id)).toHaveLength(2);
  });
});

describe("is refused", () => {
  const code = async (...args: Parameters<typeof enroll>) => (await enroll(...args)).error?.code;

  it("until a member turns it on, and from any other app", async () => {
    await saveSettings(member, connectionId, { acceptPeople: false });
    const email = address();
    expect(await code({}, { email })).toBe("enroll_disabled");
    expect(await byEmail(email)).toBeUndefined();
    const other = await connected("hydrophone");
    expect(await saveSettings(member, other, { acceptPeople: true })).toEqual({ ok: false, error: "not_found" });
    expect((await enroll({}, {}, { via: other, origin: "hydrophone" })).error.code).toBe("unsupported");
  });

  it("when the campaign is gone or in another state than the member saw", async () => {
    expect(await code({ campaignId: randomUUID() })).toBe("campaign_missing");
    expect(await code({ campaignId: "x" })).toBe("campaign_missing");
    await db.update(campaign).set({ status: "active" }).where(eq(campaign.id, campaignId));
    expect(await code()).toBe("campaign_state_changed");
    expect((await enroll({ expectedState: "active" })).result).toMatchObject({ outcome: "enrolled", campaignState: "active" });
  });

  it("with a blocked, invalid or erased person, or one sales talks to, and nothing is saved", async () => {
    const [blocked, talks] = [address(), address()];
    await addSuppressions(member, [{ kind: "email", value: blocked }]);
    expect(await code({}, { email: blocked })).toBe("suppressed");
    expect(await code({}, { email: "nie-adres" })).toBe("invalid_email");
    expect(await code({}, { email: `x@nomail-${tag}.example` })).toBe("invalid_email");
    expect(await byEmail(blocked)).toBeUndefined();
    expect(await byEmail(`x@nomail-${tag}.example`)).toBeUndefined();

    const deal = await createContact(member, { email: talks }, async (d) => new Map([...d].map((x) => [x, true])));
    if (!deal.ok) throw new Error(deal.error);
    await db.insert(externalRef).values({ connectionId: await connected("hydrophone"), remoteType: "deal", remoteId: "d1", localType: "contact", localId: deal.id });
    expect(await code({}, { email: talks })).toBe("suppressed");
    expect(await enrolments(deal.id)).toEqual([]);

    const [ref, email] = [{ type: "lead" as const, id: randomUUID() }, address()];
    await enroll({ ref }, { email });
    await deleteContacts(member, [(await byEmail(email)).id], false);
    expect(await code({ ref }, { email })).toBe("erased_here");
    // Erased on request: the same person as another lead does not come back either.
    const asked = address();
    await enroll({}, { email: asked });
    await deleteContacts(member, [(await byEmail(asked)).id], false, undefined, true);
    expect(await code({}, { email: asked })).toBe("suppressed");
    expect(await byEmail(asked)).toBeUndefined();
  });

  it("when it is no lead or its date makes no sense, and an erased person stays erased while both happen at once", async () => {
    expect(await code({ ref: { type: "deal", id: "x" } })).toBe("invalid");
    expect(await code({ basis: { confirmed: true, confirmedAt: "0000-01-01T00:00:00Z" } })).toBe("invalid");
    const [ref, email] = [{ type: "lead" as const, id: randomUUID() }, address()];
    await enroll({ ref }, { email });
    const person = await byEmail(email);
    let answer: ReturnType<typeof code> | undefined;
    await db.transaction(async (tx) => {
      await deleteContacts(member, [person.id], false, tx);
      answer = code({ ref }, { email });
      await new Promise((done) => setTimeout(done, 300));
    });
    expect(await answer).toBe("erased_here");
    // The erasure of a lead overtook the lead itself (K37).
    const early = { type: "lead" as const, id: randomUUID() };
    await send("record.erased", { scope: "person", ref: early, peer: null });
    expect(await code({ ref: early })).toBe("erased_here");
    expect(await byEmail(email)).toBeUndefined();
  });

  it("when the template cannot do without an AI line; with other text it goes without paying for one", async () => {
    campaignId = await newCampaign("{{aiLine}} Pozdrawiam");
    expect(await code()).toBe("needs_ai_line");
    campaignId = await newCampaign("{{aiLine|Dzień dobry}} Pozdrawiam");
    const email = address();
    expect((await enroll({}, { email })).result?.outcome).toBe("enrolled");
    expect(await db.select().from(personalization).where(and(eq(personalization.campaignId, campaignId), eq(personalization.contactId, (await byEmail(email)).id)))).toMatchObject([{ status: "failed", error: "not_generated", line: null }]);
    // A member may still ask for one, and the person is not dropped for being on no list.
    const id = (await byEmail(email)).id;
    expect(await requestLines(campaignId, { contactId: id })).toEqual({ ok: true, queued: 1 });
    await personalizeTick({ write: async () => ({ ok: true, line: "Widziałam Państwa ogrody." }) } as never).catch(() => {});
    expect(await db.select().from(personalization).where(eq(personalization.contactId, id))).toHaveLength(1);
  });
});

it("ADTsunami reads the campaigns and whether people are accepted", async () => {
  const { result } = await send("options.get", { kind: "campaigns" });
  expect(result).toMatchObject({ kind: "campaigns", accepts: true });
  expect(result.campaigns).toContainEqual({ id: campaignId, name: expect.stringMatching(/^Zapis/), state: "draft" });
  await saveSettings(member, connectionId, { acceptPeople: false });
  expect((await send("options.get", { kind: "campaigns" })).result.accepts).toBe(false);
});
