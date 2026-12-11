import { randomBytes } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { contact, contactImport, suppression } from "@/db/schema";
import { db } from "@/lib/db";
import type { ImportRow } from "@/lib/contact-import";
import {
  addSuppressions,
  addToList,
  createContact,
  createList,
  deleteContacts,
  deleteList,
  exportContacts,
  finishImport,
  getContact,
  importChunk,
  removeFromList,
  removeSuppression,
  renameList,
  searchContacts,
  startImport,
} from "@/lib/contacts";
import { createMember } from "@/lib/team";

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

    expect((await searchContacts({ q: "zażółć 100%" })).rows.map((r) => r.id)).toContain(first.id);
    expect((await searchContacts({ q: "100_" })).rows.map((r) => r.id)).not.toContain(first.id);
    const byList = await searchContacts({ listId: list.id });
    expect(byList).toMatchObject({ total: 1, rows: [{ id: first.id, lists: [expect.stringMatching(/^Search /)], blocked: false }] });

    await addSuppressions(actor, [{ kind: "domain", value: d }]);
    expect((await searchContacts({ listId: list.id, status: "blocked" })).total).toBe(1);
    expect((await searchContacts({ listId: list.id, status: "valid" })).total).toBe(0);
    const [entry] = await db.select().from(suppression).where(eq(suppression.value, d));
    await removeSuppression(entry.id);
    expect((await searchContacts({ listId: list.id, status: "valid" })).total).toBe(1);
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

  it("exports custom fields as columns with list names and status", async () => {
    const list = await createList(actor, `Export ${tag()}`);
    if (!list.ok) throw new Error(list.error);
    await createContact(actor, { email: `export@${tag()}.example`, firstName: "=1+1", custom: { city: "Łódź" }, listIds: [list.id] }, fakeCheck);
    const [header, row] = await exportContacts(list.id);
    expect(header).toEqual(["email", "first_name", "last_name", "company", "title", "website", "phone", "status", "lists", "city"]);
    expect(row).toEqual([expect.stringMatching(/^export@/), "=1+1", null, null, null, null, null, "valid", expect.stringMatching(/^Export /), "Łódź"]);
  });
});
