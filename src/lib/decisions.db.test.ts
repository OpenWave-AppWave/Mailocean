import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, like } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { apiKey, contact, contactNote, leadChange, leadEvent, leadTask, oceanProposal, session } from "@/db/schema";
import { createKey } from "@/lib/connect/keys";
import { mcp } from "@/lib/connect/mcp";
import { createContact, deleteContacts } from "@/lib/contacts";
import { setLeadDetails, setLeadStage, todayIn } from "@/lib/crm";
import { db } from "@/lib/db";
import { approveProposal, listDecisions, purgeProposals, rejectProposal } from "@/lib/decisions";
import { createMember, deactivateMember } from "@/lib/team";

const tag = randomBytes(4).toString("hex");
let member = "";
let key = "";
let reader = "";

const call = async (name: string, args: object, secret = key) => {
  const response = await mcp.handle(
    new Request("http://localhost/api/mcp", { method: "POST", headers: { authorization: `Bearer ${secret}`, "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-11-25" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) }),
  );
  const raw = await response.text();
  const { result } = JSON.parse(/^data: (.*)$/m.exec(raw)?.[1] ?? raw);
  return { raw, value: JSON.parse(result.content[0].text) };
};
const join = async (name: string) => {
  const made = await createMember(`${name}.${tag}@db-test.example`, `Decyzyjna ${name}`, `pass-${randomBytes(12).toString("hex")}`);
  if (!made.ok) throw new Error(made.error);
  return made.userId;
};
const person = async (firstName = "Łucja", lastName = "Wrońska") => {
  const made = await createContact(member, { email: `p${randomBytes(4).toString("hex")}@klient-${tag}.example`, firstName, lastName, company: "Usługi Wrońska", phone: "" }, async (d) => new Map([...d].map((x) => [x, true])));
  if (!made.ok) throw new Error(made.error);
  return made.id;
};
const seen = async (id: string) => (await listDecisions()).items.find((d) => d.id === id);
const version = async (id: string) => (await db.select({ at: contact.updatedAt }).from(contact).where(eq(contact.id, id)))[0].at.toISOString();
const stored = async (id: string) => (await db.select().from(oceanProposal).where(eq(oceanProposal.id, id)))[0];

beforeAll(async () => {
  await db.delete(oceanProposal);
  member = await join("anna");
  const make = async (scopes: string[]) => {
    const id = randomUUID();
    await db.insert(session).values({ id, token: randomUUID(), userId: member, expiresAt: new Date(Date.now() + 3_600_000), updatedAt: new Date() });
    const made = await createKey(member, id, { name: `Claude ${tag}`, scopes, days: 30 });
    if (!made.ok) throw new Error(made.error);
    return made.key;
  };
  [key, reader] = [await make(["mcp", "write"]), await make(["mcp"])];
});

afterAll(async () => {
  await db.delete(oceanProposal);
  await db.delete(apiKey).where(like(apiKey.name, `%${tag}`));
  await db.$client.end();
});

describe("a proposal", () => {
  it("changes nothing until a member approves it, then is the member's change with the assistant named", async () => {
    const id = await person();
    const token = (await call("get_contact", { id })).value.name;
    const { value } = await call("propose_note", { contactId: id, text: `Dzwonić do ${token} po 15` });
    expect(value).toEqual({ proposalId: expect.any(String), status: "pending", url: expect.stringMatching(/\/decisions$/) });
    const notes = () => db.select().from(contactNote).where(eq(contactNote.contactId, id));
    expect(await notes()).toEqual([]);
    // The value is not in the database, only on the page.
    expect(JSON.stringify((await stored(value.proposalId)).params)).not.toContain("Wrońska");
    expect(await seen(value.proposalId)).toMatchObject({ from: `Claude ${tag}`, changed: false, wish: { kind: "note", input: { text: "Dzwonić do Łucja Wrońska po 15" } } });

    const both = await Promise.all([approveProposal(member, value.proposalId, await version(id)), approveProposal(member, value.proposalId, await version(id))]);
    expect(both.map((r) => r.ok).sort()).toEqual([false, true]);
    expect(await notes()).toMatchObject([{ body: "Dzwonić do Łucja Wrońska po 15", authorId: member, originKind: "mcp", originName: `Claude ${tag}` }]);
    expect(await stored(value.proposalId)).toMatchObject({ state: "approved", decidedById: member });
    expect(await rejectProposal(member, value.proposalId)).toEqual({ ok: false, error: "already_decided" });
  });

  it("can be rejected, and asked for twice waits once", async () => {
    const id = await person();
    const [first, second] = [await call("propose_note", { contactId: id, text: "Raz" }), await call("propose_note", { contactId: id, text: "Raz" })];
    expect(second.value.proposalId).toBe(first.value.proposalId);
    // The id in capitals is the same contact, and its proposal is not lost.
    const capitals = await call("propose_note", { contactId: id.toUpperCase(), text: "Raz" });
    expect(capitals.value.proposalId).toBe(first.value.proposalId);
    expect((await call("get_contact", { id: id.toUpperCase() })).value.id).toBe(id);
    expect(await rejectProposal(member, first.value.proposalId)).toEqual({ ok: true });
    expect(await approveProposal(member, first.value.proposalId, await version(id))).toEqual({ ok: false, error: "already_decided" });
    expect(await seen(first.value.proposalId)).toBeUndefined();
  });

  it("of a lead must be looked at again when the contact changed", async () => {
    const id = await person();
    await setLeadStage(id, "new", member);
    const { value } = await call("propose_lead_change", { contactId: id, stage: "won", valueMinor: 120_000, ownerId: member });
    const before = await version(id);
    await new Promise((done) => setTimeout(done, 5));
    await setLeadDetails(id, { value: 500 }, member);
    expect(await approveProposal(member, value.proposalId, before)).toEqual({ ok: false, error: "proposal_changed" });
    const shown = await seen(value.proposalId);
    expect(shown).toMatchObject({ changed: true, contact: { stage: "new", value: 500 } });
    expect(await approveProposal(member, value.proposalId, shown?.version ?? "")).toEqual({ ok: true });
    expect((await db.select().from(contact).where(eq(contact.id, id)))[0]).toMatchObject({ leadStatus: "won", leadValue: 1200, leadOwnerId: member });
    const events = await db.select().from(leadEvent).where(and(eq(leadEvent.contactId, id), eq(leadEvent.toStage, "won")));
    expect(events).toMatchObject([{ actorId: member, originKind: "mcp" }]);
    expect(await db.select().from(leadChange).where(and(eq(leadChange.contactId, id), eq(leadChange.originKind, "mcp")))).toHaveLength(2);
  });

  it("for a member who left meanwhile is refused and changes nothing", async () => {
    const id = await person();
    const leaver = await join(`leaver${randomBytes(2).toString("hex")}`);
    const task = (await call("propose_task", { contactId: id, title: "Oferta", dueOn: todayIn(), assigneeId: leaver })).value.proposalId;
    const lead = (await call("propose_lead_change", { contactId: id, stage: "meeting", ownerId: leaver })).value.proposalId;
    await deactivateMember(member, leaver);
    for (const proposal of [task, lead]) expect(await approveProposal(member, proposal, await version(id))).toEqual({ ok: false, error: "proposal_outdated" });
    expect((await db.select().from(contact).where(eq(contact.id, id)))[0].leadStatus).toBeNull();
    expect(await db.select().from(leadTask).where(eq(leadTask.contactId, id))).toEqual([]);
  });

  it("may not carry another person's name, and dies with the contact", async () => {
    const [id, other] = [await person(), await person("Zenobia", "Kruk")];
    const foreign = (await call("get_contact", { id: other })).value.name;
    expect((await call("propose_note", { contactId: id, text: `Poleca ${foreign}` })).value).toEqual({ error: { code: "foreign_token" } });
    // Hidden inside something that looks like an address, or next to the guess of a name (K22).
    const surname = "krukowska";
    for (const text of [`ul. ${foreign} 5`, `ul. ${foreign} zenobia 5, ${foreign}`, `ul. ${foreign} ${surname} 5, ${foreign}`]) expect((await call("propose_note", { contactId: id, text })).value).toEqual({ error: { code: "foreign_token" } });
    const { value } = await call("propose_note", { contactId: other, text: `Notatka o ${foreign}` });
    await deleteContacts(member, [other], false);
    expect(await stored(value.proposalId)).toMatchObject({ state: "expired", errorCode: "erased", params: {} });
    expect(await approveProposal(member, value.proposalId, new Date().toISOString())).toEqual({ ok: false, error: "already_decided" });
    expect((await call("propose_note", { contactId: other, text: "x" })).value).toEqual({ error: { code: "not_found" } });
  });

  it("carries only tokens of its contact, and cannot measure a number or flood the page (K24)", async () => {
    const id = await person();
    const colleague = (await call("list_members", {})).value.items.find((m: { id: string }) => m.id === member).name;
    await db.update(contact).set({ phone: "600100200" }).where(eq(contact.id, id));
    const phone = (await call("get_contact", { id })).value.phone;
    const code = async (text: string) => (await call("propose_note", { contactId: id, text })).value.error?.code;
    expect(await code(`Dzwonić ${phone} do 15.01.2027`)).toBeUndefined();
    for (const text of [`12${phone}`, `PL12 1234 1234 1234 ${phone} 123`, `${phone}@a`]) expect([text, await code(text)]).toEqual([text, "invalid_input"]);
    for (const token of ["[OSOBA_000000]", colleague, (await call("get_contact", { id: await person() })).value.email]) expect(await code(`Zapytać: ${token}`)).toBe("foreign_token");
    const tokens: string[] = [];
    // One by one: a key with 15 calls waiting is refused the next one.
    for (let i = 0; i < 21; i++) tokens.push((await call("get_contact", { id: await person() })).value.email);
    expect(await code(tokens.join(" "))).toBe("too_many_tokens");
  });

  it("shows everything it holds: nothing invisible, one line for a task", async () => {
    const id = await person();
    const code = async (name: string, args: object) => (await call(name, { contactId: id, ...args })).value.error?.code;
    for (const text of ["Rabat \u202e%01\u202c", "ok\u{e0049}\u{e0047}", "zero\u0000bajt", "ab\u200bcd"]) expect(await code("propose_note", { text })).toBe("invalid_input");
    expect(await code("propose_note", { text: "Dwie\nlinie 👩\u200d💻" })).toBeUndefined();
    expect(await code("propose_task", { title: "a\nTermin: jutro", dueOn: todayIn(), assigneeId: member })).toBe("invalid_input");
  });

  it("does not wait any more once its key is revoked", async () => {
    const id = await person();
    const { value } = await call("propose_note", { contactId: id, text: "Z klucza" });
    await db.update(apiKey).set({ revokedAt: new Date() }).where(eq(apiKey.last4, key.slice(-4)));
    expect(await seen(value.proposalId)).toBeUndefined();
    expect(await approveProposal(member, value.proposalId, await version(id))).toEqual({ ok: false, error: "already_decided" });
    await db.update(apiKey).set({ revokedAt: null }).where(eq(apiKey.last4, key.slice(-4)));
    expect(await seen(value.proposalId)).toBeDefined();
  });

  it("can only be rejected once the name in it is another one", async () => {
    const id = await person();
    const { value } = await call("propose_note", { contactId: id, text: `O ${(await call("get_contact", { id })).value.name}` });
    await db.update(contact).set({ firstName: "Inna", lastName: "Osoba", company: "" }).where(eq(contact.id, id));
    expect((await seen(value.proposalId))?.wish).toBeNull();
    expect(await approveProposal(member, value.proposalId, await version(id))).toEqual({ ok: false, error: "proposal_outdated" });
    expect(await rejectProposal(member, value.proposalId)).toEqual({ ok: true });
  });

  it("is refused when it asks for nothing or for something impossible, or without the permission", async () => {
    const id = await person();
    const code = async (name: string, args: object, secret = key) => (await call(name, args, secret)).value.error?.code;
    expect(await code("propose_lead_change", { contactId: id })).toBe("nothing_to_change");
    expect(await code("propose_lead_change", { contactId: id, valueMinor: 1000 })).toBe("not_a_lead");
    expect(await code("propose_lead_change", { contactId: id, stage: "won", valueMinor: 1050 })).toBe("invalid_input");
    expect(await code("propose_task", { contactId: id, title: "x", dueOn: "2020-01-01", assigneeId: member })).toBe("invalid_due_day");
    expect(await code("propose_task", { contactId: id, title: "x", dueOn: todayIn(), assigneeId: "nobody" })).toBe("member_not_active");
    expect(await code("propose_note", { contactId: id, text: "x" }, reader)).toBe("unknown_tool");
  });

  it("ends after two weeks, and is not kept for ever", async () => {
    const id = await person();
    const { value } = await call("propose_note", { contactId: id, text: "Stara" });
    const age = (days: number) => db.update(oceanProposal).set({ expiresAt: new Date(Date.now() - days * 86_400_000) }).where(eq(oceanProposal.id, value.proposalId));
    await age(1);
    expect(await approveProposal(member, value.proposalId, await version(id))).toEqual({ ok: false, error: "already_decided" });
    await purgeProposals();
    expect((await stored(value.proposalId)).state).toBe("expired");
    await age(91);
    await purgeProposals();
    expect(await stored(value.proposalId)).toBeUndefined();
  });
});
