import { randomBytes, randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { contact, contactImport, oceanProposal, suppression } from "@/db/schema";
import { parseSuppressionLine } from "@/lib/contact-import";
import { db } from "@/lib/db";
import { addressHash, keepAway, readmit } from "@/lib/erased-address";
import type { ImportRow } from "@/lib/contact-import";
import {
  addOrFillContact,
  addSuppressions,
  listSuppressions,
  addToList,
  blockedAddresses,
  createContact,
  createList,
  deleteContacts,
  deleteList,
  exportContacts,
  finishImport,
  getContact,
  matchingContactIds,
  importChunk,
  removeFromList,
  removeSuppression,
  renameList,
  searchContacts,
  startImport,
  updateContact,
} from "@/lib/contacts";
import { createMember } from "@/lib/team";

const DAY = 86_400_000;
const tag = () => randomBytes(4).toString("hex");
// Domains starting with "nomx" have no mail server; everything else is valid.
const fakeCheck = async (domains: Iterable<string>) => new Map([...domains].map((d) => [d, !d.startsWith("nomx")]));
let actor: string;

beforeAll(async () => {
  const created = await createMember(`contacts-actor.${tag()}@db-test.example`, "Actor", "db-test-password-1234");
  if (!created.ok) throw new Error(created.error);
  actor = created.userId;
});

afterAll(async () => {
  await db.$client.end();
});

async function newImport(listName = `List ${tag()}`) {
  const started = await startImport(actor, { fileName: "leads.csv", newListName: listName });
  if (!started.ok) throw new Error(started.error);
  return started;
}

describe("importChunk", () => {
  it("adds new contacts, fills only empty fields of known ones, merges duplicates and skips bad rows", async () => {
    const d = `${tag()}.example`;
    const existing = await createContact(actor, { email: `ola@${d}`, firstName: "Ola", custom: { city: "Kraków" } }, fakeCheck);
    if (!existing.ok) throw new Error(existing.error);
    const { importId, listId } = await newImport();
    const rows: ImportRow[] = [
      { line: 2, email: ` OLA@${d.toUpperCase()} `, firstName: "Aleksandra", company: "Acme", custom: { city: "Gdańsk", size: "10" } },
      { line: 3, email: `jan@${d}`, firstName: "Jan" },
      { line: 4, email: `jan@${d}`, lastName: "Kowalski" },
      { line: 5, email: "not-an-address" },
      { line: 6, email: "" },
      { line: 7, email: `kto@nomx-${d}` },
    ];
    const result = await importChunk(importId, rows, actor, fakeCheck);
    expect(result).toEqual({
      ok: true,
      created: 2,
      updated: 1,
      invalid: 1,
      skipped: [
        { line: 5, email: "not-an-address", reason: "invalid_email" },
        { line: 6, email: "", reason: "missing_email" },
      ],
    });
    const ola = await getContact(existing.id);
    expect(ola).toMatchObject({ firstName: "Ola", company: "Acme", customFields: { city: "Kraków", size: "10" }, listIds: [listId] });
    const [jan] = await db.select().from(contact).where(eq(contact.email, `jan@${d}`));
    expect(jan).toMatchObject({ firstName: "Jan", lastName: "Kowalski", importId, emailStatus: "valid" });
    const [nomx] = await db.select().from(contact).where(eq(contact.email, `kto@nomx-${d}`));
    expect(nomx.emailStatus).toBe("invalid");

    expect(await finishImport(importId, actor)).toEqual({ ok: true });
    const [record] = await db.select().from(contactImport).where(eq(contactImport.id, importId));
    expect(record).toMatchObject({ rows: 6, created: 2, updated: 1, skipped: 2, invalid: 1 });
    expect(await importChunk(importId, rows, actor, fakeCheck)).toEqual({ ok: false, error: "import_finished" });
  });

  it("skips blocked addresses and domains", async () => {
    const d = `${tag()}.example`;
    await addSuppressions(actor, [
      { kind: "email", value: `stop@${d}` },
      { kind: "domain", value: `rival-${d}` },
    ]);
    const { importId } = await newImport();
    const result = await importChunk(
      importId,
      [
        { line: 2, email: `stop@${d}` },
        { line: 3, email: `anyone@rival-${d}` },
        { line: 4, email: `ok@${d}` },
      ],
      actor,
      fakeCheck,
    );
    expect(result).toMatchObject({ created: 1, skipped: [{ line: 2, reason: "blocked" }, { line: 3, reason: "blocked" }] });
  });

  it("a blocked address or domain stays blocked in every way of writing it", async () => {
    const t = tag();
    const [ascii, polish] = [new URL(`http://żółw-${t}.pl`).hostname, `żółw-${t}.pl`];
    for (const line of [`jan@${polish}`, `jan@${ascii}`, `@${polish}`, ascii]) {
      const entry = parseSuppressionLine(line);
      if (!entry) throw new Error(line);
      await addSuppressions(actor, [entry]);
      const emails = [`jan@${ascii}`, `Jan@${polish}`, `jan@${polish.toUpperCase()}`];
      for (const email of emails) expect(await createContact(actor, { email, listIds: [] }, fakeCheck), `${line} ${email}`).toMatchObject({ ok: false, error: "blocked" });
      const { importId } = await newImport();
      expect(await importChunk(importId, [{ line: 2, email: `Jan@${polish}` }], actor, fakeCheck)).toMatchObject({ created: 0, skipped: [{ line: 2, reason: "blocked" }] });
      await db.delete(suppression).where(eq(suppression.value, entry.value));
    }
    // One person, however they are written.
    expect(await createContact(actor, { email: `jan@${polish}`, listIds: [] }, fakeCheck)).toMatchObject({ ok: true });
    expect(await createContact(actor, { email: `jan@${ascii}`, listIds: [] }, fakeCheck)).toMatchObject({ ok: false, error: "already_exists" });
  });

  it("refuses chunks that would take an import past 50,000 rows", async () => {
    const { importId } = await newImport();
    await db.update(contactImport).set({ rows: 49_999 }).where(eq(contactImport.id, importId));
    const two = [
      { line: 1, email: `a@${tag()}.example` },
      { line: 2, email: `b@${tag()}.example` },
    ];
    expect(await importChunk(importId, two, actor, fakeCheck)).toEqual({ ok: false, error: "import_too_large" });
    expect(await importChunk(importId, two.slice(0, 1), actor, fakeCheck)).toMatchObject({ ok: true, created: 1 });
  });

  it("accepts chunks only from the member who started the import", async () => {
    const { importId } = await newImport();
    const other = await createMember(`contacts-other.${tag()}@db-test.example`, "Other", "db-test-password-1234");
    if (!other.ok) throw new Error(other.error);
    expect(await importChunk(importId, [{ line: 2, email: `x@${tag()}.example` }], other.userId, fakeCheck)).toEqual({ ok: false, error: "not_found" });
    expect(await finishImport(importId, other.userId)).toEqual({ ok: false, error: "not_found" });
  });
});

describe("lists", () => {
  it("keeps names unique regardless of case and keeps contacts when a list is deleted", async () => {
    const name = `Targi ${tag()}`;
    const list = await createList(actor, name);
    if (!list.ok) throw new Error(list.error);
    expect(await createList(actor, name.toUpperCase())).toEqual({ ok: false, error: "list_exists" });
    const other = await createList(actor, `Inna ${tag()}`);
    if (!other.ok) throw new Error(other.error);
    expect(await renameList(other.id, name.toLowerCase())).toEqual({ ok: false, error: "list_exists" });

    const c = await createContact(actor, { email: `member@${tag()}.example`, listIds: [list.id, other.id] }, fakeCheck);
    if (!c.ok) throw new Error(c.error);
    expect(await addToList(list.id, [c.id])).toBe(0);
    expect(await removeFromList(other.id, [c.id])).toBe(1);
    expect(await deleteList(list.id)).toEqual({ ok: true });
    expect(await getContact(c.id)).toMatchObject({ listIds: [] });
  });
});

describe("contacts", () => {
  it("refuses a second contact with the same address and finds contacts by search, list and status", async () => {
    const d = `${tag()}.example`;
    const list = await createList(actor, `Search ${tag()}`);
    if (!list.ok) throw new Error(list.error);
    const first = await createContact(actor, { email: `szukaj@${d}`, company: "Zażółć 100%", listIds: [list.id] }, fakeCheck);
    if (!first.ok) throw new Error(first.error);
    expect(await createContact(actor, { email: `SZUKAJ@${d}` }, fakeCheck)).toEqual({ ok: false, error: "already_exists", existingId: first.id });

    expect((await searchContacts({ q: "zażółć 100%" }, actor)).rows.map((r) => r.id)).toContain(first.id);
    expect((await searchContacts({ q: "100_" }, actor)).rows.map((r) => r.id)).not.toContain(first.id);
    const byList = await searchContacts({ listId: list.id }, actor);
    expect(byList).toMatchObject({ total: 1, rows: [{ id: first.id, lists: [expect.stringMatching(/^Search /)], blocked: false }] });

    await addSuppressions(actor, [{ kind: "domain", value: d }]);
    expect((await searchContacts({ listId: list.id, status: "blocked" }, actor)).total).toBe(1);
    expect((await searchContacts({ listId: list.id, status: "valid" }, actor)).total).toBe(0);
    const [entry] = await db.select().from(suppression).where(eq(suppression.value, d));
    await removeSuppression(entry.id);
    expect((await searchContacts({ listId: list.id, status: "valid" }, actor)).total).toBe(1);
  });

  it("refuses a blocked address and says who or what blocked it", async () => {
    const d = `${tag()}.example`;
    const add = (email: string) => createContact(actor, { email }, fakeCheck);
    await addSuppressions(actor, [{ kind: "domain", value: d }]);
    expect(await add(`Jan@${d}`)).toMatchObject({ ok: false, error: "blocked", block: { kind: "domain", value: d, reason: "member", by: expect.any(String) } });
    await db.insert(suppression).values({ kind: "email", value: `jan@${d}` });
    expect(await add(`jan@${d}`)).toMatchObject({ error: "blocked", block: { kind: "email", value: `jan@${d}`, reason: "unsubscribed", by: null } });
    expect(await add(`jan@sub.${d}`)).toMatchObject({ ok: true });
    await addSuppressions({ kind: "connection", id: randomUUID(), name: "ADTsunami" }, [{ kind: "email", value: `ola@sub.${d}` }]);
    expect(await add(`ola@sub.${d}`)).toMatchObject({ error: "blocked", block: { reason: "origin", by: null, origin: { kind: "connection", name: "ADTsunami" } } });
  });

  it("forgets the verification of an address that was changed, and only then", async () => {
    const d = `${tag()}.example`;
    const created = await createContact(actor, { email: `stary@${d}` }, fakeCheck);
    if (!created.ok) throw new Error(created.error);
    await db.update(contact).set({ verification: "ok", verifiedAt: new Date() }).where(eq(contact.id, created.id));
    const verification = async () => (await db.select({ v: contact.verification, at: contact.verifiedAt }).from(contact).where(eq(contact.id, created.id)))[0];
    await updateContact(created.id, { email: `STARY@${d}`, firstName: "Jan", listIds: [] }, fakeCheck);
    expect(await verification()).toEqual({ v: "ok", at: expect.any(Date) });
    await updateContact(created.id, { email: `nowy@${d}`, listIds: [] }, fakeCheck);
    expect(await verification()).toEqual({ v: null, at: null });
  });

  it("erases contacts and optionally blocks their addresses", async () => {
    const emails = [`erase-a@${tag()}.example`, `erase-b@${tag()}.example`];
    const a = await createContact(actor, { email: emails[0] }, fakeCheck);
    const b = await createContact(actor, { email: emails[1] }, fakeCheck);
    if (!a.ok || !b.ok) throw new Error("setup");
    expect(await deleteContacts(actor, [a.id], false)).toBe(1);
    expect(await deleteContacts(actor, [b.id], true)).toBe(1);
    expect(await db.select().from(contact).where(inArray(contact.id, [a.id, b.id]))).toEqual([]);
    const blocked = await db.select({ value: suppression.value }).from(suppression).where(inArray(suppression.value, emails));
    expect(blocked).toEqual([{ value: emails[1] }]);
  });

  it("keeps somebody who was erased on request away, until a member adds them on purpose", async () => {
    const email = `na-prosbe@${tag()}.example`;
    const made = await createContact(actor, { email }, fakeCheck);
    if (!made.ok) throw new Error("setup");
    await deleteContacts(actor, [made.id], false, undefined, true);
    const started = await startImport(actor, { fileName: "a.csv", newListName: `Powrót ${tag()}` });
    if (!started.ok) throw new Error(started.error);
    expect(await importChunk(started.importId, [{ line: 1, email: email.toUpperCase() }] as ImportRow[], actor, fakeCheck)).toMatchObject({ created: 0, updated: 0, skipped: [{ line: 1, reason: "blocked" }] });
    // Another app, an API key, the lead finder.
    expect(await addOrFillContact({ kind: "api_key", id: randomUUID(), name: "k" }, { email }, true)).toEqual({ ok: false, error: "erased_before" });
    expect(await blockedAddresses([email, `inny@${tag()}.example`])).toEqual(new Set([email]));
    const other = await createContact(actor, { email: `inna@${tag()}.example` }, fakeCheck);
    if (!other.ok) throw new Error("setup");
    expect(await updateContact(other.id, { email, listIds: [] }, fakeCheck)).toEqual({ ok: false, error: "erased_before" });
    // A key added in front of the one the hash was made with.
    const keys = process.env.ENCRYPTION_KEYS as string;
    process.env.ENCRYPTION_KEYS = `rot9:${randomBytes(32).toString("base64")},${keys}`;
    try {
      expect(await createContact(actor, { email }, fakeCheck)).toEqual({ ok: false, error: "erased_before" });
    } finally {
      process.env.ENCRYPTION_KEYS = keys;
    }
    expect(await createContact(actor, { email }, fakeCheck, undefined, true)).toMatchObject({ ok: true });
    // They did not unsubscribe: written to again, and not remembered any more.
    expect(await blockedAddresses([email])).toEqual(new Set());
  });

  it("an address that bounced or failed the verification does not become valid by an import or a save, another one does", async () => {
    const email = `odbity@${tag()}.example`;
    const made = await createContact(actor, { email }, fakeCheck);
    if (!made.ok) throw new Error("setup");
    const status = async () => (await db.select({ s: contact.emailStatus }).from(contact).where(eq(contact.id, made.id)))[0].s;
    await db.update(contact).set({ emailStatus: "invalid", verification: "invalid", verifiedAt: new Date() }).where(eq(contact.id, made.id));
    const { importId } = await newImport();
    await importChunk(importId, [{ line: 2, email }], actor, fakeCheck);
    expect(await status()).toBe("invalid");
    await updateContact(made.id, { email, listIds: [] }, fakeCheck);
    expect(await status()).toBe("invalid");
    await updateContact(made.id, { email: `inny@${tag()}.example`, listIds: [] }, fakeCheck);
    expect(await status()).toBe("valid");
  });

  it("somebody erased while the domain is looked up is not added after all", async () => {
    const email = `w-trakcie@${tag()}.example`;
    const erasing = async (domains: Iterable<string>) => {
      await keepAway([{ hash: addressHash(email), unsubscribed: false }]);
      return fakeCheck(domains);
    };
    expect(await createContact(actor, { email }, erasing)).toEqual({ ok: false, error: "erased_before" });
    await readmit(email, db);
    const { importId } = await newImport();
    expect(await importChunk(importId, [{ line: 2, email }], actor, erasing)).toMatchObject({ created: 0, skipped: [{ line: 2, reason: "blocked" }] });
  });

  it("deleting somebody whose erasure waits for a decision keeps them away too", async () => {
    const [asked, other] = [`prosil@${tag()}.example`, `zwykly@${tag()}.example`];
    const ids = [];
    for (const email of [asked, other]) {
      const made = await createContact(actor, { email }, fakeCheck);
      if (!made.ok) throw new Error("setup");
      ids.push(made.id);
    }
    await db.insert(oceanProposal).values({ source: "connection", sourceId: randomUUID(), sourceName: "ADTsunami", kind: "erasure", subjectType: "lead", subjectId: ids[0], params: {}, expiresAt: new Date(Date.now() + DAY) });
    await deleteContacts(actor, ids, false);
    expect(await blockedAddresses([asked, other])).toEqual(new Set([asked]));
  });

  it("finds a Polish domain as it is read", async () => {
    const domain = `żółw-${tag()}.pl`;
    const made = await createContact(actor, { email: `jan@${domain}` }, fakeCheck);
    if (!made.ok) throw new Error("setup");
    for (const q of [domain, `jan@${domain}`, domain.toUpperCase()]) expect((await searchContacts({ q }, actor)).rows.map((r) => r.id), q).toEqual([made.id]);
    await addSuppressions(actor, [parseSuppressionLine(domain) as { kind: "domain"; value: string }]);
    expect(await listSuppressions(domain)).toHaveLength(1);
  });

  it("exports custom fields as columns with list names and status", async () => {
    const list = await createList(actor, `Export ${tag()}`);
    if (!list.ok) throw new Error(list.error);
    await createContact(actor, { email: `export@${tag()}.example`, firstName: "=1+1", custom: { city: "Łódź" }, listIds: [list.id] }, fakeCheck);
    const [header, row] = await exportContacts({ listId: list.id }, actor);
    expect(header).toEqual(["email", "first_name", "last_name", "company", "title", "website", "phone", "status", "lists", "city"]);
    expect(row).toEqual([expect.stringMatching(/^export@/), "=1+1", null, null, null, null, null, "valid", expect.stringMatching(/^Export /), "Łódź"]);
  });

  it("puts what is over 200 custom fields into one column", async () => {
    const list = await createList(actor, `Szeroki ${tag()}`);
    if (!list.ok) throw new Error(list.error);
    const email = `szeroki@${tag()}.example`;
    await createContact(actor, { email, listIds: [list.id] }, fakeCheck);
    await db.update(contact).set({ customFields: Object.fromEntries(Array.from({ length: 202 }, (_, i) => [`k${String(i).padStart(3, "0")}`, `v${i}`])) }).where(eq(contact.email, email));
    const [header, row] = await exportContacts({ listId: list.id }, actor);
    expect([header.length, header.at(-1), row.at(-2), row.at(-1)]).toEqual([9 + 200 + 1, "other_fields", "v199", '{"k200":"v200","k201":"v201"}']);
  });
});

describe("contact list filters and sort", () => {
  it("narrows by source, data fields, stage, owner, engagement and date, and sorts by any column", async () => {
    const d = `${tag()}.example`;
    const list = await createList(actor, `Filters ${tag()}`);
    if (!list.ok) throw new Error(list.error);
    const add = async (email: string, fields: Omit<Parameters<typeof createContact>[1], "email">) => {
      const created = await createContact(actor, { email: `${email}@${d}`, listIds: [list.id], ...fields }, fakeCheck);
      if (!created.ok) throw new Error(created.error);
      return created.id;
    };
    const a = await add("anna", { firstName: "Anna", lastName: "Zielińska", company: "Beta", title: "CEO", website: "https://beta.example", custom: { source: "Apollo", city: "Kraków" } });
    const b = await add("bartek", { firstName: "Bartek", lastName: "Adamski", company: "Alfa", title: "Sales manager", custom: { city: "Gdańsk", country: "Poland" } });
    const c = await add("celina", { company: "Gamma", custom: { source: "Google Maps", linkedin: "https://linkedin.com/company/gamma", industry: "Dental clinics" } });
    await db.update(contact).set({ leadStatus: "new", leadOwnerId: actor }).where(eq(contact.id, a));
    const ids = async (filter: Parameters<typeof searchContacts>[0]) => (await searchContacts({ listId: list.id, ...filter }, actor)).rows.map((r) => r.id);

    expect(await ids({ source: "apollo" })).toEqual([a]);
    expect(await ids({ source: "maps" })).toEqual([c]);
    expect(await ids({ source: "manual" })).toEqual([b]);
    expect(await ids({ source: "import" })).toEqual([]);
    expect(await ids({ has: ["linkedin"] })).toEqual([c]);
    expect(await ids({ has: ["website", "linkedin"] })).toEqual([]);
    expect(await ids({ title: "ceo" })).toEqual([a]);
    expect(await ids({ q: "sales" })).toEqual([b]);
    expect(await ids({ city: "GDAŃ" })).toEqual([b]);
    expect(await ids({ country: "pol" })).toEqual([b]);
    expect(await ids({ industry: "dental" })).toEqual([c]);
    expect(await ids({ stage: "any" })).toEqual([a]);
    expect(await ids({ stage: "new", owner: "me" })).toEqual([a]);
    expect((await ids({ stage: "none" })).sort()).toEqual([b, c].sort());
    expect((await ids({ added: "today" })).length).toBe(3);
    expect((await ids({ engagement: "new" })).length).toBe(3);
    expect(await ids({ engagement: "contacted" })).toEqual([]);
    expect(await ids({ engagement: "replied" })).toEqual([]);
    expect(await ids({ engagement: "bounced" })).toEqual([]);

    expect(await ids({ sort: "company" })).toEqual([b, a, c]);
    expect(await ids({ sort: "company", dir: "desc" })).toEqual([c, a, b]);
    // Empty values go last in both directions.
    expect(await ids({ sort: "name" })).toEqual([b, a, c]);
    expect(await ids({ sort: "city", dir: "desc" })).toEqual([a, b, c]);

    expect(await matchingContactIds({ listId: list.id }, actor, 2)).toBeNull();
    expect((await matchingContactIds({ listId: list.id, source: "apollo" }, actor, 2))?.sort()).toEqual([a]);
    const [header, ...rows] = await exportContacts({ listId: list.id, sort: "company" }, actor);
    expect(header[0]).toBe("email");
    expect(rows.map((r) => String(r[0]).split("@")[0])).toEqual(["bartek", "anna", "celina"]);
  });
});
