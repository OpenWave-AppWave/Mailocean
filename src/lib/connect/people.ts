import { asc, eq, inArray, or, sql } from "drizzle-orm";
import { mailbox, reply, sentMessage, user } from "@/db/schema";
import { db } from "@/lib/db";
import { company, type Marked, pii, type Subject, text } from "@/lib/ocean/pii";
import type { PersonRow } from "./reads";

// Whose data may stand in a text an AI assistant sees: the contact, whoever wrote from another address, the team and the
// names on its mailboxes. Reading tools and proposals must use the same lists (`text`, `unmaskFor`).

export type Person = Pick<PersonRow, "id" | "email" | "firstName" | "lastName" | "company" | "phone" | "website" | "customFields">;

export const nameOf = (p: Pick<Person, "firstName" | "lastName">) => [p.firstName, p.lastName].filter(Boolean).join(" ") || null;

const FREE_MAIL = /^(?:gmail|googlemail|outlook|hotmail|live|yahoo|icloud|proton|protonmail|wp|o2|onet|interia|op|tlen|gazeta)\./i;
const hostOf = (website: string) => website.replace(/^https?:\/\//i, "").replace(/^www\./i, "").split(/[/?#]/)[0];

// Fields whose content says nothing about who the person is. Every other custom field is a token: members name them freely.
const PLAIN_FIELD = /^(?:city|miasto|miejscowosc|town|country|kraj|state|region|wojewodztwo|industry|branza|timezone|source|source_date|company_size|employees|size|rating|reviews)$/;

export function contactSubjects(p: Person): Subject[] {
  const domain = p.email.split("@")[1] ?? "";
  const places = [p.website && hostOf(p.website), FREE_MAIL.test(domain) ? null : domain, ...Object.entries(p.customFields).filter(([key]) => !PLAIN_FIELD.test(key)).map(([, value]) => value)];
  return [
    { id: p.id, name: nameOf(p), email: p.email, phone: p.phone, company: p.company },
    // The matcher hides an address where it stands as written: a web page, a profile, a member's own field.
    ...[...new Set(places)].filter((place): place is string => Boolean(place && place.trim().length >= 4)).map((place) => ({ id: p.id, address: place })),
  ];
}

/** Everyone in the team, also former members: their names stay in notes and histories. */
export async function teamSubjects(): Promise<Subject[]> {
  const rows = await db.select({ id: user.id, name: user.name, email: user.email }).from(user).orderBy(asc(user.id));
  return rows.map((m) => ({ id: `member:${m.id}`, name: m.name, email: m.email }));
}

/**
 * Around these contacts: whoever answered for them from another address, and the names on the mailboxes that wrote to
 * them or got their replies (quoted text repeats those).
 */
export async function senderSubjects(contactIds: string[]): Promise<Subject[]> {
  if (!contactIds.length) return [];
  const writers = db.selectDistinct({ id: reply.contactId, name: reply.fromName, email: reply.fromEmail }).from(reply).where(inArray(reply.contactId, contactIds)).orderBy(asc(reply.contactId), asc(reply.fromEmail), asc(reply.fromName));
  const boxes = db
    .select({ id: mailbox.id, name: mailbox.displayName, email: mailbox.email })
    .from(mailbox)
    .where(
      or(
        inArray(mailbox.id, db.select({ id: reply.mailboxId }).from(reply).where(inArray(reply.contactId, contactIds))),
        inArray(mailbox.id, db.select({ id: sql<string>`${sentMessage.mailboxId}` }).from(sentMessage).where(inArray(sentMessage.contactId, contactIds))),
      ),
    )
    .orderBy(asc(mailbox.id));
  const [people, ours] = await Promise.all([writers, boxes]);
  return [...people, ...ours.map((m) => ({ ...m, id: `mailbox:${m.id}` }))];
}

const plain = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").replaceAll("ł", "l").replaceAll("Ł", "L").toLowerCase();
/**
 * A text for an assistant. Of the team and the mailboxes only those the text can mention are searched for, by the first
 * letters of their names, which no Polish case ending changes: a pattern for each of hundreds would take seconds.
 */
export function written(value: string | null | undefined, subjects: Subject[], others: Subject[], max?: number): Marked | null {
  if (!value) return null;
  const folded = plain(value);
  const near = others.filter(({ name, email }) => [...(name ?? "").split(/[^\p{L}]+/u), email?.split("@")[0] ?? ""].some((part) => part.length >= 2 && folded.includes(plain(part).slice(0, Math.max(2, Math.min(3, part.length - 1))))));
  return text(value, [...subjects, ...near], max);
}

export const memberName = (name: string | null, id: string | null = null) => pii("OSOBA", name, id && `member:${id}`);

/** A contact's own fields. */
export function personFacts(p: Person & { title: string | null }, others: Subject[]) {
  const subjects = contactSubjects(p);
  return {
    name: pii("OSOBA", nameOf(p), p.id),
    email: pii("EMAIL", p.email, p.id),
    phone: pii("TELEFON", p.phone, p.id),
    company: company(p.company, subjects),
    jobTitle: written(p.title, subjects, others, 500),
    website: pii("ID", p.website, p.id),
    // Named by position, not by key: a member may put a person's name into the key as well.
    fields: Object.entries(p.customFields).map(([key, value]) => ({ key: written(key.replaceAll("_", " "), subjects, others), value: PLAIN_FIELD.test(key) ? written(value, subjects, others) : pii("ID", value, p.id) })),
  };
}

export const memberById = async (id: string) => (await db.select({ id: user.id, name: user.name }).from(user).where(eq(user.id, id)))[0] ?? null;
