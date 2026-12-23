import { and, asc, count, desc, eq, ilike, inArray, isNotNull, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { campaignContact, contact, contactImport, contactList, contactListMember, externalRef, goneMessage, mapsSearch, memberMessage, oceanProposal, outgoingMail, sentMessage, signupRequest, suppression, unsubscribeLink, user } from "@/db/schema";
import { announceErasure } from "@/lib/connect/erased";
import { db, type Executor } from "@/lib/db";
import { addressHash, erasedAmong, keepAway, readmit } from "@/lib/erased-address";
import { addressQuery, type ImportRow, isValidEmail, MAX_CUSTOM_FIELDS, MAX_IMPORT_ROWS, mergeRows, normaliseEmail } from "@/lib/contact-import";
import { type ContactFilter, defaultDir } from "@/lib/contact-filter";
import { deleteTokensOf } from "@/lib/connect/tokens";
import { checkDomains } from "@/lib/email-check";
import { cityOf, targetsOf } from "@/lib/enrichment";
import { forgetRecipients } from "@/lib/mailing/queue";
import { endSubscriptions } from "@/lib/mailing/subscriptions";
import { startOfDay } from "@/lib/time";
import { type Actor, memberOf, originOf, shownOrigin, type ShownOrigin } from "@/lib/origin";
import { isUniqueViolation, type Result } from "@/lib/team";

export const PAGE_SIZE = 50;
// Offsets beyond this are not useful and very large ones are invalid SQL.
const MAX_PAGE = 10_000;
export type ContactFields = {
  email: string;
  firstName?: string;
  lastName?: string;
  company?: string;
  title?: string;
  website?: string;
  phone?: string;
  custom?: Record<string, string>;
};
export type SkipReason = "missing_email" | "invalid_email" | "blocked";
type DomainCheck = typeof checkDomains;

const domainOf = (email: string) => email.slice(email.lastIndexOf("@") + 1);

// Subqueries name the outer table explicitly: Drizzle renders `${contact.id}` unqualified, which an inner
// table with the same column name would capture.
/** True when the address or its domain is on the blocklist; computed, so removing an entry unblocks at once. */
// Two IN lists, not one EXISTS with OR: the planner hashes them once instead of two index probes per contact (10x on 60k contacts).
export const blockedSql = sql<boolean>`("contact"."email" in (select s.value from ${suppression} s where s.kind = 'email') or split_part("contact"."email", '@', 2) in (select s.value from ${suppression} s where s.kind = 'domain'))`;
/** Cold mail takes no consent to a newsletter for its own: who is known only as a subscriber gets none (`allowColdMail`). */
export const coldSql = sql<boolean>`not "contact"."newsletter_only"`;

/** The contact's present address refused mail for good, or failed the verification: a look at its domain does not make it valid again. */
const knownBad = sql`("contact"."verification" in ('invalid', 'disposable') or exists (
  select 1 from sent_message s join campaign_contact cc on cc.id = s.campaign_contact_id
  where s.contact_id = "contact"."id" and s.to_email = "contact"."email"
    and ((s.status = 'failed' and cc.stop_reason = 'bounced') or exists (select 1 from reply r where r.contact_id = s.contact_id and r.sent_message_id = s.id and r.kind = 'bounce' and r.body like 'Delivery status: permanent%'))))`;

/** The addresses from `emails` that the blocklist covers (by address or by domain), and those of people who were erased. */
export async function blockedAddresses(emails: string[], on: Executor = db) {
  if (emails.length === 0) return new Set<string>();
  const form = new Map(emails.map((email) => [email, normaliseEmail(email)]));
  const addresses = [...new Set(form.values())];
  const domains = [...new Set(addresses.map(domainOf))];
  const rows = await on
    .select({ kind: suppression.kind, value: suppression.value })
    .from(suppression)
    .where(
      or(
        and(eq(suppression.kind, "email"), inArray(suppression.value, addresses)),
        and(eq(suppression.kind, "domain"), inArray(suppression.value, domains)),
      ),
    );
  const blockedEmails = new Set([...rows.filter((r) => r.kind === "email").map((r) => r.value), ...(await erasedAmong(addresses, on))]);
  const blockedDomains = new Set(rows.filter((r) => r.kind === "domain").map((r) => r.value));
  return new Set(emails.filter((email) => blockedEmails.has(form.get(email) as string) || blockedDomains.has(domainOf(form.get(email) as string))));
}

// ---- Lists

export function listLists() {
  return db
    .select({
      id: contactList.id,
      name: contactList.name,
      createdAt: contactList.createdAt,
      createdBy: user.name,
      size: sql<number>`(select count(*)::int from ${contactListMember} m where m.list_id = ${contactList.id})`,
    })
    .from(contactList)
    .innerJoin(user, eq(user.id, contactList.createdById))
    .orderBy(asc(sql`lower(${contactList.name})`));
}

export async function createList(actorId: string, name: string): Promise<Result<{ id: string }>> {
  try {
    const [row] = await db.insert(contactList).values({ name, createdById: actorId }).returning({ id: contactList.id });
    return { ok: true, id: row.id };
  } catch (error) {
    if (isUniqueViolation(error)) return { ok: false, error: "list_exists" };
    throw error;
  }
}

export async function renameList(id: string, name: string): Promise<Result> {
  try {
    const [row] = await db.update(contactList).set({ name }).where(eq(contactList.id, id)).returning({ id: contactList.id });
    return row ? { ok: true } : { ok: false, error: "not_found" };
  } catch (error) {
    if (isUniqueViolation(error)) return { ok: false, error: "list_exists" };
    throw error;
  }
}

/** Contacts stay in the base and on their other lists. */
export async function deleteList(id: string): Promise<Result> {
  const [row] = await db.delete(contactList).where(eq(contactList.id, id)).returning({ id: contactList.id });
  return row ? { ok: true } : { ok: false, error: "not_found" };
}

// ---- Import

export async function startImport(
  actorId: string,
  input: { fileName: string; listId?: string; newListName?: string },
): Promise<Result<{ importId: string; listId: string }>> {
  let listId = input.listId;
  if (input.newListName) {
    const created = await createList(actorId, input.newListName);
    if (!created.ok) return created;
    listId = created.id;
  } else {
    const [existing] = await db.select({ id: contactList.id }).from(contactList).where(eq(contactList.id, listId ?? ""));
    if (!existing) return { ok: false, error: "invalid_list" };
  }
  const [row] = await db.insert(contactImport).values({ fileName: input.fileName, listId, createdById: actorId }).returning({ id: contactImport.id });
  return { ok: true, importId: row.id, listId: listId as string };
}

/**
 * Stores one chunk of an import. Known addresses only get their empty fields filled (existing values and
 * custom keys win), every stored contact joins the import's list, blocked and malformed rows are skipped.
 */
export async function importChunk(
  importId: string,
  rows: ImportRow[],
  actorId: string,
  check: DomainCheck = checkDomains,
): Promise<Result<{ created: number; updated: number; invalid: number; skipped: { line: number; email: string; reason: SkipReason }[] }>> {
  // Reserve the rows first, so parallel or replayed chunks cannot push an import past the cap.
  const [reserved] = await db
    .update(contactImport)
    .set({ rows: sql`${contactImport.rows} + ${rows.length}` })
    .where(
      and(
        eq(contactImport.id, importId),
        eq(contactImport.createdById, actorId),
        isNull(contactImport.finishedAt),
        sql`${contactImport.rows} + ${rows.length} <= ${MAX_IMPORT_ROWS}`,
      ),
    )
    .returning({ listId: contactImport.listId });
  if (!reserved) {
    const [found] = await db
      .select({ finishedAt: contactImport.finishedAt })
      .from(contactImport)
      .where(and(eq(contactImport.id, importId), eq(contactImport.createdById, actorId)));
    return { ok: false, error: !found ? "not_found" : found.finishedAt ? "import_finished" : "import_too_large" };
  }

  const skipped: { line: number; email: string; reason: SkipReason }[] = [];
  const candidates: ImportRow[] = [];
  for (const row of rows) {
    const email = normaliseEmail(row.email);
    if (!email) skipped.push({ line: row.line, email: "", reason: "missing_email" });
    else if (!isValidEmail(email)) skipped.push({ line: row.line, email: row.email.slice(0, 254), reason: "invalid_email" });
    else candidates.push({ ...row, email });
  }
  const blocked = await blockedAddresses([...new Set(candidates.map((r) => r.email))]);
  const accepted = mergeRows(
    candidates.filter((r) => {
      if (!blocked.has(r.email)) return true;
      skipped.push({ line: r.line, email: r.email, reason: "blocked" });
      return false;
    }),
    // One lock order for every chunk, so concurrent imports of overlapping addresses cannot deadlock.
  ).sort((a, b) => (a.email < b.email ? -1 : 1));
  const domainValid = await check(accepted.map((r) => domainOf(r.email)));

  const fill = (column: PgColumn, name: string) => sql`coalesce(nullif(${column}, ''), excluded.${sql.identifier(name)})`;
  let stored: { id: string; inserted: boolean; status: "valid" | "invalid" }[] = [];
  try {
    stored =
      accepted.length === 0
        ? []
        : await db.transaction(async (tx) => {
          // Asked again: the look-up of domains took a while, and somebody may have been erased meanwhile.
          const gone = await erasedAmong(accepted.map((r) => r.email), tx);
          for (const r of accepted) if (gone.has(r.email)) skipped.push({ line: r.line, email: r.email, reason: "blocked" });
          const added = accepted.filter((r) => !gone.has(r.email));
          if (!added.length) return [];
          const upserted = await tx
            .insert(contact)
            .values(
              added.map((r) => ({
                email: r.email,
                firstName: r.firstName,
                lastName: r.lastName,
                company: r.company,
                title: r.title,
                website: r.website,
                phone: r.phone,
                customFields: r.custom ?? {},
                emailStatus: domainValid.get(domainOf(r.email)) === false ? ("invalid" as const) : ("valid" as const),
                importId,
                createdById: actorId,
              })),
            )
            .onConflictDoUpdate({
              target: contact.email,
              set: {
                firstName: fill(contact.firstName, "first_name"),
                lastName: fill(contact.lastName, "last_name"),
                company: fill(contact.company, "company"),
                title: fill(contact.title, "title"),
                website: fill(contact.website, "website"),
                phone: fill(contact.phone, "phone"),
                // Right side of || wins: keys the contact already has keep their values.
                customFields: sql`excluded.custom_fields || ${contact.customFields}`,
                emailStatus: sql`case when ${knownBad} then 'invalid' else excluded.email_status end`,
                // A member brings them for cold mail, too.
                newsletterOnly: false,
                updatedAt: new Date(),
              },
            })
            .returning({ id: contact.id, inserted: sql<boolean>`(xmax = 0)`, status: contact.emailStatus });
          if (reserved.listId) {
            await tx
              .insert(contactListMember)
              .values(upserted.map((c) => ({ listId: reserved.listId as string, contactId: c.id })))
              .onConflictDoNothing();
          }
          return upserted;
        });
  } catch (error) {
    // Drizzle errors carry every bound value: log the code only, never the chunk (SR-204).
    const code = (error as { cause?: { code?: string } }).cause?.code ?? "unknown";
    console.error(`contacts import ${importId}: chunk failed (${code})`);
    await db.update(contactImport).set({ rows: sql`${contactImport.rows} - ${rows.length}` }).where(eq(contactImport.id, importId));
    return { ok: false, error: "generic" };
  }

  const created = stored.filter((c) => c.inserted).length;
  const invalid = stored.filter((c) => c.status === "invalid").length;
  await db
    .update(contactImport)
    .set({
      created: sql`${contactImport.created} + ${created}`,
      updated: sql`${contactImport.updated} + ${stored.length - created}`,
      skipped: sql`${contactImport.skipped} + ${skipped.length}`,
      invalid: sql`${contactImport.invalid} + ${invalid}`,
    })
    .where(eq(contactImport.id, importId));
  return { ok: true, created, updated: stored.length - created, invalid, skipped: skipped.sort((a, b) => a.line - b.line) };
}

export async function finishImport(importId: string, actorId: string): Promise<Result> {
  const [row] = await db
    .update(contactImport)
    .set({ finishedAt: new Date() })
    .where(and(eq(contactImport.id, importId), eq(contactImport.createdById, actorId), isNull(contactImport.finishedAt)))
    .returning({ id: contactImport.id });
  return row ? { ok: true } : { ok: false, error: "not_found" };
}

// ---- Contacts

const ZONE = "Europe/Warsaw";
const field = (key: string) => sql`"contact"."custom_fields" ->> ${key}`;
const like = (value: string) => `%${value.replace(/[\\%_]/g, "\\$&")}%`;
const SOURCE_LABEL = { apollo: "Apollo", maps: "Google Maps" } as const;
const sentToContact = sql`(exists (select 1 from sent_message s where s.contact_id = "contact"."id" and s.status = 'sent') or exists (select 1 from member_message m where m.contact_id = "contact"."id" and m.status = 'sent'))`;
const replyOfKind = (kind: "reply" | "bounce") => sql`exists (select 1 from reply r where r.contact_id = "contact"."id" and r.kind = ${kind})`;

/** The WHERE clause for a contact filter; `memberId` resolves the owner value "me". */
function filterWhere(filter: ContactFilter, memberId: string) {
  const conditions: SQL[] = [];
  const { q, listId, status } = filter;
  if (q) {
    const pattern = like(q);
    conditions.push(
      or(ilike(contact.email, like(addressQuery(q))), ilike(contact.firstName, pattern), ilike(contact.lastName, pattern), ilike(contact.company, pattern), ilike(contact.title, pattern)) as SQL,
    );
  }
  if (listId) conditions.push(sql`exists (select 1 from ${contactListMember} m where m.contact_id = "contact"."id" and m.list_id = ${listId})`);
  if (status === "blocked") conditions.push(blockedSql);
  else if (status) conditions.push(and(eq(contact.emailStatus, status), sql`not ${blockedSql}`) as SQL);
  if (filter.added) {
    const now = new Date();
    const since = filter.added === "today" ? startOfDay(ZONE, now) : new Date(now.getTime() - (filter.added === "7d" ? 7 : 30) * 86_400_000);
    conditions.push(sql`${contact.createdAt} >= ${since}`);
  }
  if (filter.source === "apollo" || filter.source === "maps") conditions.push(sql`${field("source")} = ${SOURCE_LABEL[filter.source]}`);
  else if (filter.source === "import") conditions.push(isNotNull(contact.importId));
  else if (filter.source === "manual") conditions.push(sql`${contact.importId} is null and ${field("source")} is null and not exists (select 1 from subscription n where n.contact_id = ${contact.id} and n.created_at = ${contact.createdAt})`);
  if (filter.engagement === "new") conditions.push(sql`not ${sentToContact}`);
  else if (filter.engagement === "contacted") conditions.push(sentToContact);
  else if (filter.engagement === "replied") conditions.push(replyOfKind("reply"));
  else if (filter.engagement === "bounced") conditions.push(replyOfKind("bounce"));
  if (filter.stage === "none") conditions.push(isNull(contact.leadStatus));
  else if (filter.stage === "any") conditions.push(isNotNull(contact.leadStatus));
  else if (filter.stage) conditions.push(eq(contact.leadStatus, filter.stage));
  const owner = filter.owner === "me" ? memberId : filter.owner;
  if (owner) conditions.push(eq(contact.leadOwnerId, owner));
  for (const key of filter.has ?? []) {
    conditions.push(key === "linkedin" ? sql`coalesce(${field("linkedin")}, '') <> ''` : sql`coalesce(${key === "website" ? contact.website : contact.phone}, '') <> ''`);
  }
  if (filter.title) conditions.push(ilike(contact.title, like(filter.title)));
  for (const key of ["city", "country", "industry"] as const) {
    const value = filter[key];
    if (value) conditions.push(sql`${field(key)} ilike ${like(value)}`);
  }
  return conditions.length ? and(...conditions) : undefined;
}

const listNames = sql<string[]>`coalesce((select array_agg(l.name order by lower(l.name)) from ${contactListMember} m join ${contactList} l on l.id = m.list_id where m.contact_id = "contact"."id"), '{}')`;

function orderBy({ sort = "added", dir }: ContactFilter): SQL[] {
  const direction = dir ?? defaultDir(sort);
  const by = (expression: SQL | PgColumn) => (direction === "asc" ? sql`${expression} asc nulls last` : sql`${expression} desc nulls last`);
  if (sort === "added") return [by(contact.createdAt), asc(contact.email)];
  if (sort === "email") return [by(contact.email)];
  if (sort === "name") return [by(sql`lower(nullif(${contact.lastName}, ''))`), by(sql`lower(nullif(${contact.firstName}, ''))`), asc(contact.email)];
  if (sort === "city") return [by(sql`lower(nullif(${field("city")}, ''))`), asc(contact.email)];
  return [by(sql`lower(nullif(${contact.company}, ''))`), asc(contact.email)];
}

export async function searchContacts(filter: ContactFilter, memberId: string) {
  const where = filterWhere(filter, memberId);
  const page = Math.min(Math.max(1, filter.page ?? 1), MAX_PAGE);
  const [rows, [{ total }]] = await Promise.all([
    db
      .select({
        id: contact.id,
        email: contact.email,
        firstName: contact.firstName,
        lastName: contact.lastName,
        company: contact.company,
        title: contact.title,
        city: sql<string | null>`${field("city")}`,
        country: sql<string | null>`${field("country")}`,
        source: sql<string | null>`${field("source")}`,
        imported: sql<boolean>`${contact.importId} is not null`,
        newsletterOnly: contact.newsletterOnly,
        leadStatus: contact.leadStatus,
        emailStatus: contact.emailStatus,
        verification: contact.verification,
        blocked: blockedSql,
        lists: listNames,
        createdAt: contact.createdAt,
      })
      .from(contact)
      .where(where)
      .orderBy(...orderBy(filter))
      .limit(PAGE_SIZE)
      .offset((page - 1) * PAGE_SIZE),
    db.select({ total: count() }).from(contact).where(where),
  ]);
  return { rows, total, page, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)) };
}

/** Ids of every contact matching a filter, for bulk actions on "all matching"; null when more than `limit`. */
export async function matchingContactIds(filter: ContactFilter, memberId: string, limit: number) {
  const rows = await db
    .select({ id: contact.id })
    .from(contact)
    .where(filterWhere(filter, memberId))
    .limit(limit + 1);
  return rows.length > limit ? null : rows.map((r) => r.id);
}

export async function getContact(id: string) {
  const [row] = await db
    .select({
      id: contact.id,
      email: contact.email,
      firstName: contact.firstName,
      lastName: contact.lastName,
      company: contact.company,
      title: contact.title,
      website: contact.website,
      phone: contact.phone,
      customFields: contact.customFields,
      emailStatus: contact.emailStatus,
      verification: contact.verification,
      verifiedAt: contact.verifiedAt,
      leadStatus: contact.leadStatus,
      blocked: blockedSql,
      createdAt: contact.createdAt,
      createdBy: user.name,
      originKind: contact.originKind,
      originName: contact.originName,
      newsletterOnly: contact.newsletterOnly,
      coldAllowedAt: contact.coldAllowedAt,
      coldAllowedBy: sql<string | null>`(select u.name from ${user} u where u.id = "contact"."cold_allowed_by_id")`,
      importFile: contactImport.fileName,
    })
    .from(contact)
    .leftJoin(user, eq(user.id, contact.createdById))
    .leftJoin(contactImport, eq(contactImport.id, contact.importId))
    .where(eq(contact.id, id));
  if (!row) return null;
  const lists = await db.select({ listId: contactListMember.listId }).from(contactListMember).where(eq(contactListMember.contactId, id));
  return { ...row, listIds: lists.map((l) => l.listId) };
}

const columns = (input: ContactFields) => ({
  email: normaliseEmail(input.email),
  firstName: input.firstName ?? null,
  lastName: input.lastName ?? null,
  company: input.company ?? null,
  title: input.title ?? null,
  website: input.website ?? null,
  phone: input.phone ?? null,
  customFields: input.custom ?? {},
});

export type Block = { kind: "email" | "domain"; value: string; at: Date; by: string | null; origin: ShownOrigin | null; reason: "member" | "origin" | "reply" | "unsubscribed" };

/** The blocklist entry that covers an address, with who or what added it; the address's own entry before its domain's. */
async function blockOf(email: string, on: Executor): Promise<Block | undefined> {
  const [row] = await on
    .select({ kind: suppression.kind, value: suppression.value, at: suppression.createdAt, by: user.name, replyId: suppression.replyId, originKind: suppression.originKind, originName: suppression.originName })
    .from(suppression)
    .leftJoin(user, eq(user.id, suppression.createdById))
    .where(or(and(eq(suppression.kind, "email"), eq(suppression.value, email)), and(eq(suppression.kind, "domain"), eq(suppression.value, domainOf(email)))))
    .orderBy(desc(suppression.kind))
    .limit(1);
  if (!row) return undefined;
  const { kind, value, at, by } = row;
  const origin = shownOrigin(row);
  return { kind, value, at, by, origin, reason: by ? "member" : origin ? "origin" : row.replyId ? "reply" : "unsubscribed" };
}

async function statusFor(email: string, check: DomainCheck) {
  const valid = (await check([domainOf(email)])).get(domainOf(email));
  return valid === false ? ("invalid" as const) : ("valid" as const);
}

async function existingId(email: string, on: Executor = db) {
  const [row] = await on.select({ id: contact.id }).from(contact).where(eq(contact.email, normaliseEmail(email)));
  return row?.id;
}

/**
 * Adds one contact; refused for an address that is already saved or on the blocklist, and for somebody who was erased
 * unless a member says so (`returning`). Whoever unsubscribed since goes to the blocklist then.
 */
export async function createContact(
  actor: Actor,
  input: ContactFields & { listIds?: string[] },
  check: DomainCheck = checkDomains,
  on: Executor = db,
  returning = false,
): Promise<Result<{ id: string }> | { ok: false; error: "already_exists"; existingId: string } | { ok: false; error: "blocked"; block: Block }> {
  const duplicate = await existingId(input.email, on);
  if (duplicate) return { ok: false, error: "already_exists", existingId: duplicate };
  const values = columns(input);
  const block = await blockOf(values.email, on);
  if (block) return { ok: false, error: "blocked", block };
  if (!returning && (await erasedAmong([values.email], on)).size) return { ok: false, error: "erased_before" };
  // Looked up first: a transaction must not wait for DNS.
  const emailStatus = await statusFor(values.email, check);
  try {
    const id = await on.transaction(async (tx) => {
      // Again, after the look-up of the domain.
      if (!returning && (await erasedAmong([values.email], tx)).size) return null;
      const [row] = await tx
        .insert(contact)
        .values({ ...values, emailStatus, createdById: memberOf(actor), ...originOf(actor) })
        .returning({ id: contact.id });
      if (returning) await comeBack(tx, values.email, memberOf(actor));
      if (input.listIds?.length) await tx.insert(contactListMember).values(input.listIds.map((listId) => ({ listId, contactId: row.id })));
      return row.id;
    });
    return id ? { ok: true, id } : { ok: false, error: "erased_before" };
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    return { ok: false, error: "already_exists", existingId: (await existingId(input.email, on)) ?? "" };
  }
}

async function comeBack(tx: Executor, email: string, memberId: string | null) {
  if (!(await readmit(email, tx))) return;
  await tx.insert(suppression).values({ kind: "email", value: email, createdById: memberId }).onConflictDoNothing();
  await tx.update(contact).set({ declinedAt: new Date() }).where(eq(contact.email, email));
}

const FILLED = ["firstName", "lastName", "company", "title", "website", "phone"] as const;

/**
 * Adds a contact, or completes a saved one with the same address: only empty fields are filled, nothing a member wrote is
 * replaced. Refused for a contact in a running sequence, because its next mail would carry the new values, and for the
 * time zone of a saved contact, which decides when mail goes out. `mailable`: whether the domain takes mail, looked up before the caller's transaction.
 */
export async function addOrFillContact(actor: Actor, input: ContactFields, mailable: boolean, on: Executor = db): Promise<Result<{ id: string; created: boolean }>> {
  return on.transaction(async (tx) => {
    // Not `update`: that would hold up an enrolment of this contact, which waits for us in turn.
    const find = () => tx.select().from(contact).where(eq(contact.email, normaliseEmail(input.email))).for("no key update");
    let [saved] = await find();
    if (!saved) {
      const created = await createContact(actor, input, async (domains) => new Map([...domains].map((d) => [d, mailable])), tx);
      if (created.ok) return { ok: true, id: created.id, created: true };
      // Someone added the same address a moment ago.
      if (created.error !== "already_exists") return { ok: false, error: created.error };
      [saved] = await find();
      if (!saved) return { ok: false, error: "changed" };
    }
    const fields = Object.fromEntries(FILLED.filter((f) => input[f] && !saved[f]).map((f) => [f, input[f]]));
    // A city or LinkedIn address the contact has under another name also counts as filled: paid lookups go by it.
    const [had, city] = [targetsOf(saved), cityOf(saved.customFields)];
    const custom = Object.entries(input.custom ?? {}).filter(([key, value]) => {
      const alone = { [key]: value };
      const adds = targetsOf({ ...saved, customFields: alone });
      return !Object.hasOwn(saved.customFields, key) && !(city && cityOf(alone)) && !(had.linkedinPerson && adds.linkedinPerson) && !(had.linkedinCompany && adds.linkedinCompany);
    });
    if (custom.length && Object.keys(saved.customFields).length + custom.length > MAX_CUSTOM_FIELDS) return { ok: false, error: "too_many_fields" };
    if (custom.some(([key]) => key === "timezone")) return { ok: false, error: "time_zone_set_by_members" };
    if (Object.keys(fields).length || custom.length) {
      const [running] = await tx.select({ id: campaignContact.id }).from(campaignContact).where(and(eq(campaignContact.contactId, saved.id), eq(campaignContact.status, "active"))).limit(1);
      if (running) return { ok: false, error: "in_campaign" };
      await tx
        .update(contact)
        .set({ ...fields, customFields: { ...saved.customFields, ...Object.fromEntries(custom) }, updatedAt: new Date() })
        .where(eq(contact.id, saved.id));
    }
    return { ok: true, id: saved.id, created: false };
  });
}

export async function updateContact(
  id: string,
  input: ContactFields & { listIds: string[] },
  check: DomainCheck = checkDomains,
  returning = false,
): Promise<Result | { ok: false; error: "already_exists"; existingId: string }> {
  const values = columns(input);
  const duplicate = await existingId(values.email);
  if (duplicate && duplicate !== id) return { ok: false, error: "already_exists", existingId: duplicate };
  // Only a new address: the contact's own is not among the erased ones.
  if (!returning && !duplicate && (await erasedAmong([values.email])).size) return { ok: false, error: "erased_before" };
  const emailStatus = await statusFor(values.email, check);
  try {
    const found = await db.transaction(async (tx) => {
      const [old] = await tx.select({ email: contact.email }).from(contact).where(eq(contact.id, id)).for("no key update");
      const [row] = await tx
        .update(contact)
        .set({
          ...values,
          emailStatus: sql`case when ${contact.email} = ${values.email} and ${knownBad} then 'invalid' else ${emailStatus} end`,
          // The verification service checked the old address, not a new one.
          verification: sql`case when ${contact.email} = ${values.email} then ${contact.verification} end`,
          verifiedAt: sql`case when ${contact.email} = ${values.email} then ${contact.verifiedAt} end`,
          updatedAt: new Date(),
        })
        .where(eq(contact.id, id))
        .returning({ id: contact.id });
      if (!row) return false;
      // They agreed with another address.
      if (old?.email !== values.email) await endSubscriptions(tx, { contactIds: [id] });
      if (returning) await comeBack(tx, values.email, null);
      await tx.delete(contactListMember).where(eq(contactListMember.contactId, id));
      if (input.listIds.length) await tx.insert(contactListMember).values(input.listIds.map((listId) => ({ listId, contactId: id })));
      return true;
    });
    return found ? { ok: true } : { ok: false, error: "not_found" };
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    return { ok: false, error: "already_exists", existingId: (await existingId(values.email)) ?? "" };
  }
}

/**
 * Permanent erasure. `block` also adds the addresses to the blocklist; `keepOut` leaves only a hash of them, for people who
 * asked to be erased (also when their request still waits for a decision). Unsubscribe links in delivered mail go on working either way, without the address.
 */
export async function deleteContacts(actorId: string, ids: string[], block: boolean, on: Executor = db, keepOut = false) {
  if (ids.length === 0) return 0;
  return on.transaction(async (tx) => {
    // Locked first, so that no send adds another link meanwhile.
    await tx.select({ id: contact.id }).from(contact).where(inArray(contact.id, ids)).orderBy(contact.id).for("update");
    const links = await tx.select({ id: unsubscribeLink.id, email: unsubscribeLink.email }).from(unsubscribeLink).where(inArray(unsubscribeLink.contactId, ids));
    if (links.length) {
      const hashed = links.map((link) => addressHash(link.email as string));
      await tx.execute(sql`update ${unsubscribeLink} l set contact_id = null, email = null, email_hash = v.hash from unnest(${sql.param(links.map((link) => link.id))}::uuid[], ${sql.param(hashed)}::text[]) as v(id, hash) where l.id = v.id`);
    }
    // What they were sent stays known by its id alone, so that a later "remove me" is understood.
    const wrote = [
      ...(await tx.select({ messageId: sentMessage.messageId, email: sql<string>`coalesce(${sentMessage.toEmail}, ${contact.email})`, mailboxId: sentMessage.mailboxId, mailboxEmail: sentMessage.mailboxEmail, sentAt: sentMessage.sentAt }).from(sentMessage).innerJoin(contact, eq(contact.id, sentMessage.contactId)).where(and(inArray(sentMessage.contactId, ids), ne(sentMessage.status, "failed")))),
      ...(await tx.select({ messageId: memberMessage.messageId, email: memberMessage.toEmail, mailboxId: memberMessage.mailboxId, mailboxEmail: memberMessage.mailboxEmail, sentAt: memberMessage.sentAt }).from(memberMessage).where(and(inArray(memberMessage.contactId, ids), or(ne(memberMessage.status, "failed"), sql`${memberMessage.error} like 'uncertain%'`)))),
    ];
    for (let i = 0; i < wrote.length; i += 5000) await tx.insert(goneMessage).values(wrote.slice(i, i + 5000).map(({ email, ...message }) => ({ ...message, emailHash: addressHash(email) }))).onConflictDoNothing();
    // Also an address they had before; the log looks for the present one below.
    await tx.update(outgoingMail).set({ toEmail: null }).where(and(inArray(outgoingMail.contactId, ids), isNotNull(outgoingMail.toEmail)));
    const deleted = await tx.delete(contact).where(inArray(contact.id, ids)).returning({ id: contact.id, email: contact.email, phone: contact.phone, firstName: contact.firstName, lastName: contact.lastName, declinedAt: contact.declinedAt });
    const away: typeof deleted = [];
    // What AI assistants know the person by stands for no one from now on.
    if (deleted.length) {
      await deleteTokensOf(tx, deleted);
      await forgetRecipients(deleted.map((d) => d.email), tx);
      await tx.delete(signupRequest).where(inArray(signupRequest.email, deleted.map((d) => d.email)));
      const theirs = sql`${oceanProposal.subjectId} = any(${sql.param(deleted.map((d) => d.id))})`;
      await tx.select({ id: oceanProposal.id }).from(oceanProposal).where(theirs).orderBy(oceanProposal.id).for("update");
      // Somebody asked for this in another way than the one the member took: the wish counts all the same.
      const asked = await tx.select({ id: oceanProposal.subjectId }).from(oceanProposal).where(and(theirs, inArray(oceanProposal.state, ["pending", "expired"]), eq(oceanProposal.kind, "erasure")));
      const wished = new Set(asked.map((row) => row.id));
      away.push(...deleted.filter((d) => keepOut || wished.has(d.id)));
      await tx.update(oceanProposal).set({ state: "expired", errorCode: "erased" }).where(and(theirs, eq(oceanProposal.state, "pending")));
      await tx.update(oceanProposal).set({ params: {} }).where(theirs);
      // The lead finder's searches of the last month, which they may have come from.
      const emails = sql`${sql.param(deleted.map((d) => d.email))}::text[]`;
      await tx.execute(sql`update ${mapsSearch} set results = (select coalesce(jsonb_agg(p), '[]') from jsonb_array_elements(results) p where not (p->'emails' ?| ${emails})) where exists (select 1 from jsonb_array_elements(results) p where p->'emails' ?| ${emails})`);
      await announceErasure(tx, actorId, deleted.map((d) => d.id));
      // In other apps they stay known by their ids alone, so that nothing brings them back.
      await tx.update(externalRef).set({ erasedAt: new Date(), url: null, status: null, statusAt: null }).where(and(eq(externalRef.localType, "contact"), sql`${externalRef.localId} = any(${sql.param(deleted.map((d) => d.id))})`));
    }
    await keepAway([...new Set([...away, ...deleted.filter((d) => d.declinedAt)])].map((d) => ({ hash: addressHash(d.email), unsubscribed: d.declinedAt !== null })), tx);
    if (block && deleted.length) {
      await tx
        .insert(suppression)
        .values(deleted.map((d) => ({ kind: "email" as const, value: d.email, createdById: actorId })))
        // A member's block must outlive a reply category change.
        .onConflictDoUpdate({ target: [suppression.kind, suppression.value], set: { replyId: null, createdById: actorId }, setWhere: isNotNull(suppression.replyId) });
    }
    return deleted.length;
  });
}

/** Somebody we know only as a newsletter's subscriber may get cold mail from now on: one person at a time, a member's decision. */
export const allowColdMail = async (id: string, memberId: string) => (await db.update(contact).set({ newsletterOnly: false, coldAllowedById: memberId, coldAllowedAt: new Date() }).where(and(eq(contact.id, id), eq(contact.newsletterOnly, true))).returning({ id: contact.id })).length > 0;

export async function addToList(listId: string, ids: string[]) {
  if (ids.length === 0) return 0;
  const rows = await db
    .insert(contactListMember)
    .select(
      db
        .select({ listId: sql`${listId}::uuid`.as("list_id"), contactId: contact.id, addedAt: sql`now()`.as("added_at") })
        .from(contact)
        .where(inArray(contact.id, ids)),
    )
    .onConflictDoNothing()
    .returning({ id: contactListMember.contactId });
  return rows.length;
}

export async function removeFromList(listId: string, ids: string[]) {
  if (ids.length === 0) return 0;
  const rows = await db
    .delete(contactListMember)
    .where(and(eq(contactListMember.listId, listId), inArray(contactListMember.contactId, ids)))
    .returning({ id: contactListMember.contactId });
  return rows.length;
}

// ---- Blocklist

export async function addSuppressions(actor: Actor, entries: { kind: "email" | "domain"; value: string }[], on: Executor = db) {
  if (entries.length === 0) return 0;
  await endSubscriptions(on, { emails: entries.filter((e) => e.kind === "email").map((e) => e.value) });
  const author = { createdById: memberOf(actor), ...originOf(actor) };
  const added = await on
    .insert(suppression)
    .values(entries.map((e) => ({ ...e, ...author })))
    .onConflictDoUpdate({ target: [suppression.kind, suppression.value], set: { replyId: null, ...author }, setWhere: isNotNull(suppression.replyId) })
    .returning({ id: suppression.id });
  return added.length;
}

export function listSuppressions(q?: string) {
  const pattern = q ? `%${addressQuery(q).replace(/[\\%_]/g, "\\$&")}%` : undefined;
  return db
    .select({ id: suppression.id, kind: suppression.kind, value: suppression.value, createdAt: suppression.createdAt, createdBy: user.name, originKind: suppression.originKind, originName: suppression.originName })
    .from(suppression)
    .leftJoin(user, eq(user.id, suppression.createdById))
    .where(pattern ? ilike(suppression.value, pattern) : undefined)
    .orderBy(desc(suppression.createdAt))
    .limit(500);
}

export async function removeSuppression(id: string): Promise<Result> {
  const [row] = await db.delete(suppression).where(eq(suppression.id, id)).returning({ id: suppression.id });
  return row ? { ok: true } : { ok: false, error: "not_found" };
}

// ---- Export

const MAX_EXPORT_FIELDS = 200;

/** Header + rows for CSV export; custom fields become extra columns. */
export async function exportContacts(filter: ContactFilter, memberId: string) {
  const rows = await db
    .select({
      email: contact.email,
      firstName: contact.firstName,
      lastName: contact.lastName,
      company: contact.company,
      title: contact.title,
      website: contact.website,
      phone: contact.phone,
      customFields: contact.customFields,
      emailStatus: contact.emailStatus,
      blocked: blockedSql,
      lists: listNames,
    })
    .from(contact)
    .where(filterWhere(filter, memberId))
    .orderBy(...orderBy(filter));
  const keys = [...new Set(rows.flatMap((r) => Object.keys(r.customFields)))].sort();
  // Every column costs a cell in every row: what is over the limit goes together into one.
  const customKeys = keys.slice(0, MAX_EXPORT_FIELDS);
  const over = new Set(keys.slice(MAX_EXPORT_FIELDS));
  const others = (fields: Record<string, string>) => {
    const left = Object.entries(fields).filter(([key]) => over.has(key));
    return left.length ? JSON.stringify(Object.fromEntries(left)) : null;
  };
  const header = ["email", "first_name", "last_name", "company", "title", "website", "phone", "status", "lists", ...customKeys, ...(over.size ? ["other_fields"] : [])];
  const body = rows.map((r) => [
    r.email,
    r.firstName,
    r.lastName,
    r.company,
    r.title,
    r.website,
    r.phone,
    r.blocked ? "blocked" : r.emailStatus,
    r.lists.join(", "),
    ...customKeys.map((k) => r.customFields[k]),
    ...(over.size ? [others(r.customFields)] : []),
  ]);
  return [header, ...body];
}
