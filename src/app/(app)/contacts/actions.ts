"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { parseContactFilter } from "@/lib/contact-filter";
import { importRow, isValidEmail, toStorable, MAX_CHUNK_ROWS, MAX_CUSTOM_FIELDS, normaliseEmail, normaliseKey, parseSuppressionLine } from "@/lib/contact-import";
import {
  addSuppressions,
  addToList, allowColdMail,
  createContact,
  createList,
  deleteContacts,
  deleteList,
  finishImport,
  importChunk,
  matchingContactIds,
  removeFromList,
  removeSuppression,
  renameList,
  startImport,
  updateContact,
} from "@/lib/contacts";
import { withoutQueryValues } from "@/lib/db";
import { requireMember } from "@/lib/session";

const id = z.uuid();
const listName = z.string().max(100).transform((s) => toStorable(s).trim()).pipe(z.string().min(1));
const optional = z
  .string()
  .max(500)
  .transform((s) => toStorable(s).trim() || undefined);
const contactInput = z.object({
  email: z.string().max(254).transform((s) => toStorable(s).trim()),
  firstName: optional,
  lastName: optional,
  company: optional,
  title: optional,
  website: optional,
  phone: optional,
  custom: z.array(z.object({ key: z.string().max(100), value: z.string().max(500).transform(toStorable) })).max(MAX_CUSTOM_FIELDS),
  listIds: z.array(id).max(200),
});
export type ContactInput = z.input<typeof contactInput>;

const refresh = () => revalidatePath("/contacts", "layout");

export async function startImportAction(input: { fileName: string; listId?: string; newListName?: string }) {
  const { user } = await requireMember();
  const fileName = z.string().max(255).transform((s) => toStorable(s).trim()).pipe(z.string().min(1)).safeParse(input.fileName);
  const listId = id.optional().safeParse(input.listId || undefined);
  const newListName = listName.optional().safeParse(input.newListName || undefined);
  if (!fileName.success || !listId.success || !newListName.success || !listId.data === !newListName.data) {
    return { ok: false, error: "invalid_list" } as const;
  }
  return withoutQueryValues(startImport(user.id, { fileName: fileName.data, listId: listId.data, newListName: newListName.data }));
}

export async function importChunkAction(importId: string, rows: unknown) {
  const { user } = await requireMember();
  const parsedId = id.safeParse(importId);
  const parsedRows = z.array(importRow).max(MAX_CHUNK_ROWS).safeParse(rows);
  if (!parsedId.success) return { ok: false, error: "not_found" } as const;
  if (!parsedRows.success) return { ok: false, error: "invalid_rows" } as const;
  return withoutQueryValues(importChunk(parsedId.data, parsedRows.data, user.id));
}

export async function finishImportAction(importId: string) {
  const { user } = await requireMember();
  const parsedId = id.safeParse(importId);
  if (!parsedId.success) return { ok: false, error: "not_found" } as const;
  const result = await withoutQueryValues(finishImport(parsedId.data, user.id));
  refresh();
  return result;
}

type Saved = Awaited<ReturnType<typeof createContact>> | Awaited<ReturnType<typeof updateContact>>;

// Declared, because inference folds the refusals with details (`blocked`, `already_exists`) into a plain error.
export async function saveContactAction(contactId: string | null, input: ContactInput, returning = false): Promise<Saved> {
  const { user } = await requireMember();
  const parsed = contactInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid_contact" } as const;
  const { custom, listIds, ...fields } = parsed.data;
  if (!isValidEmail(normaliseEmail(fields.email))) return { ok: false, error: "invalid_email" } as const;
  const customFields: Record<string, string> = {};
  for (const { key, value } of custom) {
    const k = normaliseKey(key);
    if (k && value.trim() && !Object.hasOwn(customFields, k)) customFields[k] = value.trim();
  }
  const data = { ...fields, custom: customFields, listIds };
  if (contactId === null) {
    const result = await withoutQueryValues(createContact(user.id, data, undefined, undefined, returning === true));
    refresh();
    return result;
  }
  const parsedId = id.safeParse(contactId);
  if (!parsedId.success) return { ok: false, error: "not_found" } as const;
  const result = await withoutQueryValues(updateContact(parsedId.data, data, undefined, returning === true));
  refresh();
  return result;
}

// "All matching" acts on at most this many contacts at once; larger selections narrow the filter first.
const MAX_BULK = 5000;

export async function bulkContactsAction(input: {
  ids?: string[];
  query?: string;
  /** With `query`: how many contacts the member saw and confirmed. */
  expected?: number;
  op: "add_to_list" | "remove_from_list" | "delete";
  listId?: string;
  block?: boolean;
}) {
  const { user } = await requireMember();
  const parsed = z
    .object({
      ids: z.array(id).min(1).max(500).optional(),
      // Ten capped text fields of non-ASCII text, percent-encoded, stay well under this.
      query: z.string().max(12_000).optional(),
      expected: z.number().int().min(1).max(MAX_BULK).optional(),
      op: z.enum(["add_to_list", "remove_from_list", "delete"]),
      listId: id.optional(),
      block: z.boolean().optional(),
    })
    .refine((v) => (v.ids === undefined ? v.query !== undefined && v.expected !== undefined : v.query === undefined))
    .safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid_selection" } as const;
  const { op, listId, block, query } = parsed.data;
  if (op !== "delete" && !listId) return { ok: false, error: "invalid_list" } as const;
  const ids = query === undefined ? (parsed.data.ids as string[]) : await withoutQueryValues(matchingContactIds(parseContactFilter(new URLSearchParams(query)), user.id, MAX_BULK));
  if (ids === null) return { ok: false, error: "too_many_contacts" } as const;
  // The filter is re-run now: if contacts were added or removed since the member confirmed, act on nothing.
  if (query !== undefined && ids.length !== parsed.data.expected) return { ok: false, error: "selection_changed" } as const;
  const count =
    op === "delete" ? await withoutQueryValues(deleteContacts(user.id, ids, block === true)) : op === "add_to_list" ? await withoutQueryValues(addToList(listId as string, ids)) : await withoutQueryValues(removeFromList(listId as string, ids));
  refresh();
  return { ok: true, count } as const;
}

/** One person at a time: a consent to a newsletter is none to cold mail, so somebody has to decide it for them. */
export async function allowColdMailAction(contactId: string) {
  const { user } = await requireMember();
  const parsed = id.safeParse(contactId);
  const done = parsed.success && (await withoutQueryValues(allowColdMail(parsed.data, user.id)));
  refresh();
  return done ? ({ ok: true } as const) : ({ ok: false, error: "not_found" } as const);
}

export async function deleteContactAction(contactId: string, block: boolean) {
  const { user } = await requireMember();
  const parsedId = id.safeParse(contactId);
  if (!parsedId.success) return { ok: false, error: "not_found" } as const;
  const count = await withoutQueryValues(deleteContacts(user.id, [parsedId.data], block === true));
  refresh();
  return count ? ({ ok: true } as const) : ({ ok: false, error: "not_found" } as const);
}

export async function createListAction(name: string) {
  const { user } = await requireMember();
  const parsed = listName.safeParse(name);
  if (!parsed.success) return { ok: false, error: "invalid_list_name" } as const;
  const result = await withoutQueryValues(createList(user.id, parsed.data));
  refresh();
  return result;
}

export async function renameListAction(listId: string, name: string) {
  await requireMember();
  const parsedId = id.safeParse(listId);
  const parsed = listName.safeParse(name);
  if (!parsedId.success) return { ok: false, error: "not_found" } as const;
  if (!parsed.success) return { ok: false, error: "invalid_list_name" } as const;
  const result = await withoutQueryValues(renameList(parsedId.data, parsed.data));
  refresh();
  return result;
}

export async function deleteListAction(listId: string) {
  await requireMember();
  const parsedId = id.safeParse(listId);
  if (!parsedId.success) return { ok: false, error: "not_found" } as const;
  const result = await withoutQueryValues(deleteList(parsedId.data));
  refresh();
  return result;
}

export async function addSuppressionsAction(lines: string[]) {
  const { user } = await requireMember();
  const parsed = z.array(z.string().max(320)).max(1000).safeParse(lines);
  if (!parsed.success) return { ok: false, error: "too_many_lines" } as const;
  const entries = new Map<string, { kind: "email" | "domain"; value: string }>();
  const invalid: string[] = [];
  for (const line of parsed.data) {
    if (!line.trim()) continue;
    const entry = parseSuppressionLine(line);
    if (entry) entries.set(`${entry.kind}:${entry.value}`, entry);
    else invalid.push(line.trim().slice(0, 100));
  }
  const added = await withoutQueryValues(addSuppressions(user.id, [...entries.values()]));
  refresh();
  return { ok: true, added, existing: entries.size - added, invalid: invalid.slice(0, 50), invalidCount: invalid.length } as const;
}

export async function removeSuppressionAction(entryId: string) {
  await requireMember();
  const parsedId = id.safeParse(entryId);
  if (!parsedId.success) return { ok: false, error: "not_found" } as const;
  const result = await withoutQueryValues(removeSuppression(parsedId.data));
  refresh();
  return result;
}
