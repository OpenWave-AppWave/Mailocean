import { randomBytes, randomUUID } from "node:crypto";
import { eq, inArray, like } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { apiKey, piiToken, piiTokenRef, reply, session } from "@/db/schema";
import { createCampaign } from "@/lib/campaigns";
import { api } from "@/lib/connect/api";
import { createKey } from "@/lib/connect/keys";
import { mcp, readTools } from "@/lib/connect/mcp";
import { contactSubjects, personFacts, writerSubjects, written } from "@/lib/connect/people";
import { decodeTokens, tokens } from "@/lib/connect/tokens";
import { addToList, createContact, createList, deleteContacts } from "@/lib/contacts";
import { addNote, addTask, setLeadDetails, setLeadStage, todayIn } from "@/lib/crm";
import { db } from "@/lib/db";
import { connectMailbox, deleteMailbox } from "@/lib/mailboxes";
import { mask, piiHmac } from "@/lib/ocean/pii";
import { createMember } from "@/lib/team";
import { signedIn } from "@/test/signed-in";

const tag = randomBytes(4).toString("hex");
const digits = String(100_000 + (parseInt(tag, 16) % 900_000));
const phone = `+48 600 ${digits.slice(0, 3)} ${digits.slice(3)}`;
let member = "";
let key = "";
let restKey = "";
let box = "";
let campaignId = "";

const post = async (secret: string, body: object, headers: Record<string, string> = {}) =>
  mcp.handle(new Request("http://localhost/api/mcp", { method: "POST", headers: { authorization: `Bearer ${secret}`, "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-11-25", ...headers }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, ...body }) }));
const rpc = async (method: string, params: object) => {
  const raw = await (await post(key, { method, params })).text();
  return { raw, result: JSON.parse(/^data: (.*)$/m.exec(raw)?.[1] ?? raw).result };
};
const call = async (name: string, args: object = {}) => {
  const { raw, result } = await rpc("tools/call", { name, arguments: args });
  return { raw, failed: result.isError as boolean, value: JSON.parse(result.content[0].text) };
};
const make = async (scopes: string[]) => {
  const id = randomUUID();
  await db.insert(session).values({ id, token: randomUUID(), userId: member, expiresAt: new Date(Date.now() + 3_600_000), updatedAt: new Date() });
  return createKey(member, id, { name: `Klucz Bogny ${tag}`, scopes, days: 30 });
};

beforeAll(async () => {
  const made = await createMember(`bogna.${tag}@db-test.example`, "Bogna Opiekunka", `pass-${randomBytes(12).toString("hex")}`);
  if (!made.ok) throw new Error(made.error);
  member = made.userId;
  const [assistant, rest] = [await make(["mcp"]), await make(["read", "pii:read", "replies:read"])];
  if (!assistant.ok || !rest.ok) throw new Error("setup");
  [key, restKey] = [assistant.key, rest.key];
  const server = (host: string, port: number) => ({ host: `${host}.example.test`, port });
  const connected = await connectMailbox(
    await signedIn(member),
    { email: `kasia@nasza-${tag}.example`, provider: "generic", password: "p", displayName: "Kasimira Nadawcza", smtp: server("smtp", 465), imap: server("imap", 993), username: "u", dailyLimit: 100, minIntervalMinutes: 1, signature: null },
    async () => ({ smtp: null, imap: null }),
  );
  if (!connected.ok) throw new Error(connected.error);
  box = connected.id;
  const campaign = await createCampaign(member, `Kampania Bogny Opiekunki ${tag}`, null);
  if (!campaign.ok) throw new Error(campaign.error);
  campaignId = campaign.id;
});

afterAll(async () => {
  await db.delete(apiKey).where(like(apiKey.name, `%${tag}`));
  await deleteMailbox(member, box);
  await db.$client.end();
});

/** A lead with a person's data in every place a member or a stranger can type it. */
async function lead(extra: Partial<Parameters<typeof createContact>[1]> = {}) {
  const custom = { city: "Gdańsk", linkedin_url: "https://linkedin.com/in/lucja-w", imie_zony: "Zenobia", team_size: "12" };
  const made = await createContact(member, { email: `lucja.${randomBytes(3).toString("hex")}@studio-${tag}.example`, firstName: "Łucja", lastName: "Wrońska", company: "Usługi Wrońska", phone, title: "Właścicielka Usługi Wrońska", website: `https://www.wronska-${tag}.example/o-mnie`, custom, ...extra }, async (d) => new Map([...d].map((x) => [x, true])));
  if (!made.ok) throw new Error(made.error);
  const id = made.id;
  const list = await createList(member, `Znajomi Łucji Wrońskiej ${randomUUID()}`);
  if (list.ok) await addToList(list.id, [id]);
  await setLeadStage(id, "meeting", { kind: "api_key", id: randomUUID(), name: "Klucz Bogny" });
  await setLeadDetails(id, { value: 1200, ownerId: member }, member);
  await addNote(id, member, `Rozmowa z Wrońską i Tymoteuszem Zastępcą, Bogna oddzwoni, ${phone}, PESEL 44051401359, wronska-${tag}.example`);
  await addTask(id, member, { title: "Oferta dla Łucji, pyta Opiekunkę", dueOn: todayIn(), assigneeId: member });
  const [row] = await db.insert(reply).values({ contactId: id, mailboxId: box, campaignId, messageId: `<${randomUUID()}@x>`, fromEmail: `tymoteusz@inna-${tag}.example`, fromName: "Tymoteusz Zastępca", subject: "Re: Pani Łucjo", body: `Kasimira Nadawcza napisała:\nPani Wrońska wróci jutro. Tymoteusz Zastępca, tymoteusz@inna-${tag}.example`, summary: "Zastępca Łucji prosi Kasimirę o kontakt", kind: "reply", category: "interested", categorySetBy: "ai", receivedAt: new Date() }).returning();
  return { id, replyId: row.id };
}
const SECRETS = ["Łucj", "lucja", "Wrońsk", "wronsk", `studio-${tag}`, digits, `${digits.slice(0, 3)} ${digits.slice(3)}`, "Zenobi", "44051401359", "Tymoteusz", "tymoteusz", "Zastępc", "Bogn", "bogna", "Opiekunk", "Kasimir", "Nadawcz"];

describe("tools", () => {
  it("are only reads, each with a schema a client can fill in", async () => {
    const { result } = await rpc("tools/list", {});
    expect(result.tools.map((t: { name: string }) => t.name).sort()).toEqual(["find_contacts", "get_campaign_stats", "get_contact", "get_reply", "get_results", "list_campaigns", "list_members", "list_replies"]);
    for (const tool of result.tools) {
      expect(tool.annotations.readOnlyHint).toBe(true);
      expect(tool.inputSchema).toMatchObject({ type: "object", additionalProperties: false });
    }
  });

  it("never give a person's data, a member's name or a mailbox in any answer (SC-002)", async () => {
    const { id, replyId } = await lead();
    const calls: Record<string, object> = {
      find_contacts: { updatedSince: new Date(Date.now() - 60_000).toISOString(), limit: 5 },
      get_contact: { id },
      list_replies: { contactId: id },
      get_reply: { id: replyId },
      list_campaigns: { limit: 5 },
      get_campaign_stats: { id: campaignId },
      get_results: {},
      list_members: {},
    };
    expect(Object.keys(calls).sort()).toEqual(readTools.map((t) => t.name).sort());
    for (const [name, args] of Object.entries(calls)) {
      const { raw, failed } = await call(name, args);
      expect([name, failed]).toEqual([name, false]);
      for (const secret of SECRETS) expect([name, secret, raw.includes(secret)]).toEqual([name, secret, false]);
    }
  });

  it("keep the facts and give a person one token everywhere", async () => {
    const { id, replyId } = await lead({ company: "Ogrody Sp. z o.o." });
    const { value } = await call("get_contact", { id });
    expect(value).toMatchObject({ id, stage: "meeting", valueMinor: 120_000, currency: "PLN", blocked: false, company: "Ogrody Sp. z o.o.", owner: { id: member } });
    expect(value.fields.find((f: { key: string }) => f.key === "city").value).toBe("Gdańsk");
    const entry = (kind: string) => value.timeline.find((e: { kind: string }) => e.kind === kind);
    expect(entry("stage")).toMatchObject({ from: null, to: "meeting", by: null, source: { kind: "api_key", name: expect.stringMatching(/^Klucz \[OSOBA_\w{6}\]$/) } });
    expect(entry("value")).toMatchObject({ valueMinor: 120_000, by: value.owner.name });
    expect(entry("note").text).toContain(`Rozmowa z ${value.name} i [OSOBA_`);
    expect(entry("note").text).toContain(value.phone);
    const { value: answer } = await call("get_reply", { id: replyId });
    expect(answer).toMatchObject({ contactId: id, contactName: value.name, category: "interested", verified: true });
    expect(answer.text).toContain(`Pani ${value.name} wróci jutro. ${answer.fromName}, ${answer.fromEmail}`);
  });

  it("hide people in every form a review found leaking", async () => {
    const helper = await createMember(`olga.${tag}@db-test.example`, "Olga Orzeł", `pass-${randomBytes(12).toString("hex")}`);
    expect(helper.ok).toBe(true);
    const { id } = await lead({
      firstName: "",
      lastName: "",
      email: `adam.nowicki@firma-${tag}.example`,
      company: "Bogna Opiekunka Sp. z o.o.",
      website: "https://www.facebook.com/jkow92",
      custom: { city: "Gdańsk, Lipowa 7", source: "linkedin.com/in/jk-92", profil: "https://www.linkedin.com/in/jk-92-xyz/", zona: "Zenobia" },
    });
    await addNote(id, member, `Oferta dla Oldze i Orła, Bo\u00adgna dzwoni. facebook.com/jkow92, linkedin.com/in/jk-92-xyz, www.inna-${tag}.example. Pan Adam Nowicki pytał o Zenobię.`);
    await setLeadDetails(id, { value: 435 }, member);
    const other = await createCampaign(member, `Oferta Kasimiry Nadawczej ${tag}`, null);
    expect(other.ok).toBe(true);
    const { raw, value } = await call("get_contact", { id });
    for (const secret of ["Oldz", "Orła", "gna dzwoni", "jkow92", "jk-92", `inna-${tag}`, "Nowicki", "Zenobi", "Bogna", "Lipowa"]) expect([secret, raw.includes(secret)]).toEqual([secret, false]);
    expect(value.timeline.find((e: { kind: string }) => e.kind === "value").valueMinor).toBe(43_500);
    expect((await call("list_campaigns", { limit: 5 })).raw).not.toMatch(/Kasimir|Nadawcz/);
  });

  it.each([
    ["https://www.facebook.com/profile.php?id=100012345678901", ["https://www.facebook.com/profile.php?id=100012345678901", "id 100012345678901"]],
    ["https://firma.example/p?u=jkow92", ["https://firma.example/p?u=jkow92"]],
    ["https://m.facebook.com/jkow92", ["facebook.com/jkow92"]],
    ["https://www.facebook.com/jkow92/about", ["facebook.com/jkow92", "@jkow92"]],
    ["https://www.linkedin.com/in/jk-92-xyz/details/experience", ["linkedin.com/in/jk-92-xyz"]],
    ["https://pl.linkedin.com/in/jk92", ["www.linkedin.com/in/jk92"]],
  ])("hide the page %s however a note writes it", async (page, notes) => {
    for (const extra of [{ website: page }, { website: "", custom: { profil: page } }]) {
      const { id } = await lead(extra);
      await addNote(id, member, notes.join(" oraz "));
      const { raw } = await call("get_contact", { id });
      for (const secret of ["100012345678901", "jkow92", "jk-92", "jk92"]) expect([secret, raw.includes(secret)]).toEqual([secret, false]);
    }
  });

  it("mask a page of new people in Polish without holding up the process (K21)", () => {
    const word = () => randomBytes(5).toString("hex").replace(/\d/g, (d) => "ąćęłńóśźżo"[Number(d)]);
    const team = Array.from({ length: 50 }, () => ({ id: "team", name: `${word()} ${word()}` }));
    const items = Array.from({ length: 25 }, (_, i) => {
      const person = { id: randomUUID(), email: `${word()}@x${i}.example`, firstName: word(), lastName: word(), company: `${word()} Sp. z o.o.`, phone: `+48 6${String(10_000_000 + i * 7919)}`, title: `${word()} ${word()}`, website: null, customFields: Object.fromEntries(Array.from({ length: 30 }, (_, k) => [`pole_${k}`, `${word()} ${word()}`])) };
      const subjects = [...contactSubjects(person), ...writerSubjects({ contactId: person.id, fromName: `${word()} ${word()}`, fromEmail: `a@y${i}.example` })];
      return { ...personFacts(person, subjects, team), summary: written(`Łatwo zażółcić ${word()} jaźń. `.repeat(10), subjects, team) };
    });
    return mask(items, { hmacKey: Buffer.alloc(32), store: { issue: async (v) => new Map(v.map((x) => [x.hmac, "[ID_000000]"])), reveal: async () => new Map(), linked: async () => new Set() } }).then(() => undefined);
  }, 2_000);

  it("answer a full page of contacts with many fields without holding up the process", async () => {
    const custom = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`pole_${i}`, `https://strona${i}-${tag}.example/a/b`]));
    const since = new Date().toISOString();
    for (let i = 0; i < 25; i++) await lead({ custom });
    const started = performance.now();
    const { value } = await call("find_contacts", { updatedSince: since });
    expect(value.items).toHaveLength(25);
    expect(value.items[0]).not.toHaveProperty("fields");
    expect(performance.now() - started).toBeLessThan(8_000);
  }, 60_000);

  it("leave out the texts of a contact that a crowd answered for", async () => {
    const { id, replyId } = await lead();
    await db.insert(reply).values(Array.from({ length: 45 }, (_, i) => ({ contactId: id, messageId: `<${randomUUID()}@x>`, fromEmail: `n${i}@obcy.example`, fromName: `Obcy ${i}`, subject: "x", kind: "reply" as const, category: "other" as const, receivedAt: new Date() })));
    const { value } = await call("get_contact", { id });
    expect(value.textsLeftOut).toBe(true);
    expect(value.timeline.find((e: { kind: string }) => e.kind === "note").text).toBeNull();
    expect((await call("get_reply", { id: replyId })).value).toMatchObject({ id: replyId, subject: null, text: null });
  });

  it("find a person by a whole value or its token, never by a part", async () => {
    const { id } = await lead({ firstName: "Łucja", lastName: `Wrońska-${tag.replace(/\d/g, "x")}` });
    const { value } = await call("get_contact", { id });
    const found = async (args: object) => (await call("find_contacts", args)).value.items.map((c: { id: string }) => c.id);
    const email = (await decodeTokens(value.email)).text;
    const name = (await decodeTokens(value.name)).text;
    for (const args of [{ email: value.email }, { name: value.name }, { phone: value.phone }, { email: email.toUpperCase() }, { phone: phone.replace("+", "00") }, { phone: phone.slice(4) }, { name: ` ${name.toLowerCase().replace(" ", "  ")} ` }]) expect([args, await found(args)]).toEqual([args, expect.arrayContaining([id])]);
    for (const args of [{ email: email.slice(0, 8) }, { email: "%" }, { name: name.split(" ")[1] }, { name: " " }, { phone: digits }, { phone: "x" }]) expect([args, await found(args)]).toEqual([args, []]);
    expect((await call("find_contacts", { cursor: value.email })).value).toEqual({ error: { code: "invalid_input", fields: ["cursor"] } });
  });

  it("answer a wrong call with a code", async () => {
    expect((await call("get_contact", { id: randomUUID() })).value).toEqual({ error: { code: "not_found" } });
    expect((await call("get_reply", { id: randomUUID() })).value).toEqual({ error: { code: "not_found" } });
    expect((await call("find_contacts", { cursor: "abc" })).value).toEqual({ error: { code: "invalid_cursor" } });
    expect((await call("find_contacts", { stage: "planet" })).value).toEqual({ error: { code: "invalid_input", fields: ["stage"] } });
    expect((await call("get_results", { since: "2026-12-01" })).failed).toBe(true);
  });
});

describe("two kinds of key", () => {
  const ping = { method: "tools/list", params: {} };
  it("open only their own door", async () => {
    expect((await post(key, ping)).status).toBe(200);
    expect((await post(restKey, ping)).status).toBe(401);
    expect((await post(key, ping, { origin: "https://evil.example" })).status).toBe(403);
    const rest = (secret: string) => api.handle(new Request("http://localhost/api/v1/members", { headers: { authorization: `Bearer ${secret}` } }));
    expect((await rest(restKey)).status).toBe(200);
    expect((await rest(key)).status).toBe(401);
  });

  it("are never mixed, neither in the panel nor in the database", async () => {
    for (const scopes of [["mcp", "read"], ["mcp", "pii:read"], ["mcp", "replies:read"], ["write"], []]) expect(await make(scopes)).toEqual({ ok: false, error: "invalid_key_options" });
    const mixed = db.insert(apiKey).values({ name: `x ${tag}`, scopes: ["mcp", "write", "pii:read"], hash: randomUUID(), last4: "aaaa", createdById: member });
    await expect(mixed).rejects.toMatchObject({ cause: { constraint: "api_key_kind_check" } });
  });
});

describe("tokens", () => {
  const value = (v: string, subject: string | null) => ({ kind: "EMAIL" as const, value: v, hmac: piiHmac(tokens.hmacKey, "EMAIL", v), subject });

  it("stay the same for the same value, also when asked for at the same moment, and hide it in the database", async () => {
    const values = Array.from({ length: 20 }, (_, i) => value(`p${i}.${tag}@klient.example`, null));
    const all = await Promise.all(Array.from({ length: 6 }, (_, i) => tokens.store.issue(i % 2 ? values : [...values].reverse())));
    for (const one of all) expect(Object.fromEntries(one)).toEqual(Object.fromEntries(all[0]));
    const made = [...all[0].values()];
    expect(new Set(made).size).toBe(20);
    expect(JSON.stringify(await db.select().from(piiToken).where(inArray(piiToken.token, made)))).not.toContain(tag);
    expect(await decodeTokens(`Napisz do ${all[0].get(values[0].hmac)} i [OSOBA_000000]`)).toEqual({ text: `Napisz do p0.${tag}@klient.example i [OSOBA_000000]`, unknown: 1 });
  });

  it("are known to belong to a contact only where they were made for it", async () => {
    const [{ id }, { id: other }] = [await lead(), await lead({ firstName: "Inna", lastName: "Osoba" })];
    const { name, email } = (await call("get_contact", { id })).value;
    expect(await tokens.store.linked([name, email, "[OSOBA_000000]"], [id])).toEqual(new Set([name, email]));
    expect(await tokens.store.linked([name, email], [other])).toEqual(new Set());
  });

  it("go away with the contact, and a deleted one gets no new ones", async () => {
    const { id } = await lead();
    const { value: shown } = await call("get_contact", { id });
    const refs = () => db.select().from(piiTokenRef).where(eq(piiTokenRef.subject, id));
    expect((await refs()).length).toBeGreaterThan(5);
    expect(await deleteContacts(member, [id], false)).toBe(1);
    expect(await refs()).toEqual([]);
    expect(await decodeTokens(shown.email)).toEqual({ text: shown.email, unknown: 1 });
    expect((await call("find_contacts", { email: shown.email })).value).toEqual({ error: { code: "unknown_token" } });
    await expect(tokens.store.issue([value("x@klient.example", id)])).rejects.toThrow("erased");
  });

  it("go away with the contact also when a text about someone else made them", async () => {
    const { id } = await lead();
    const { id: other } = await lead({ firstName: "Inna", lastName: "Osoba", phone: "", company: "", custom: {}, website: "", title: "" });
    const email = `mowa.${tag}@klient.example`;
    const mentioned = await createContact(member, { email, firstName: "", lastName: "", company: "", phone: "" }, async (d) => new Map([...d].map((x) => [x, true])));
    if (!mentioned.ok) throw new Error(mentioned.error);
    await addNote(other, member, `Polecił nas ${email}`);
    const { value: shown } = await call("get_contact", { id: other });
    const token = /Polecił nas (\[EMAIL_\w{6}\])/.exec(JSON.stringify(shown))?.[1] ?? "";
    expect((await decodeTokens(token)).text).toBe(email);
    await deleteContacts(member, [mentioned.id], false);
    expect((await decodeTokens(token)).unknown).toBe(1);
    // Deleting people while an answer about others with the same company is being made.
    const more = await Promise.all(Array.from({ length: 4 }, () => lead()));
    const [answers] = await Promise.all([Promise.all(more.map((m) => call("get_contact", { id: m.id }))), deleteContacts(member, [id], false)]);
    expect(answers.map((a) => a.failed)).toEqual([false, false, false, false]);
  });
});
