import { asc, inArray } from "drizzle-orm";
import { mailbox, reply, user } from "@/db/schema";
import { db } from "@/lib/db";
import { company, type Marked, pii, type Subject, text } from "@/lib/ocean/pii";
import { isFreeMailDomain } from "@/lib/reply-parse";
import type { PersonRow } from "./reads";

// Whose data may stand in a text an AI assistant sees: the contact, whoever wrote from another address, the team and the
// names on its mailboxes. Reading tools and proposals must use the same lists (`text`, `unmaskFor`).

export type Person = Pick<PersonRow, "id" | "email" | "firstName" | "lastName" | "company" | "phone" | "website" | "customFields">;

export const nameOf = (p: Pick<Person, "firstName" | "lastName">) => [p.firstName, p.lastName].filter(Boolean).join(" ") || null;

// Fields whose content says nothing about who the person is. Every other custom field is a token: members name them freely.
const PLACE_FIELD = /^(?:city|miasto|miejscowosc|town|country|kraj|state|region|wojewodztwo|industry|branza|timezone|source)$/;
const NUMBER_FIELD = /^(?:source_date|company_size|employees|size|rating|reviews)$/;
/** A place, an industry or a number. A street with a number or a profile in such a field is personal all the same. */
const isPlain = (key: string, value: string) => (PLACE_FIELD.test(key) && !/[\d/@]/.test(value)) || (NUMBER_FIELD.test(key) && /^[\d\s.,+<>–-]{1,30}$/.test(value));

const SHARED_SITE = /^(?:[a-z]{2,3}\.)?(?:linkedin|facebook|fb|instagram|x|twitter|tiktok|youtube|google|pinterest|behance|github)\.[a-z.]{2,6}$/i;
/** How a web address may stand in a text: without the scheme, the site alone, and the name of a profile. */
function addresses(value: string): string[] {
  const bare = value.trim().replace(/^https?:\/\//i, "").replace(/^www\./i, "").split(/[?#]/)[0].replace(/\/+$/, "");
  const [host, ...path] = bare.split("/");
  if (!/^[^\s@]+\.\p{L}{2,}$/u.test(host)) return [value.trim()];
  return SHARED_SITE.test(host) ? [bare, ...path.slice(-1).filter((handle) => handle.length >= 5)] : [bare, host];
}
const ownDomain = (email: string) => {
  const domain = email.split("@")[1] ?? "";
  return isFreeMailDomain(domain) ? [] : [domain];
};

const ROLE = /^(?:biuro|info|kontakt|contact|office|sales|sprzedaz|hello|admin|sekretariat|recepcja|marketing|support|noreply|mail|post|firma)$/i;
/** With no name given, the address is the only place it stands: "adam.nowicki@firma.pl". */
const nameInAddress = (email: string) =>
  email
    .split("@")[0]
    .split(/[^\p{L}]+/u)
    .filter((part) => part.length >= 3 && !ROLE.test(part))
    .join(" ") || null;

export function contactSubjects(p: Person): Subject[] {
  const own = Object.entries(p.customFields).flatMap(([key, value]) => (isPlain(key, value) ? [] : [value.trim()]));
  const places = new Set([...(p.website ? addresses(p.website) : []), ...ownDomain(p.email), ...own.flatMap(addresses)]);
  return [
    { id: p.id, name: nameOf(p) ?? nameInAddress(p.email), email: p.email, phone: p.phone, company: p.company },
    // The matcher hides an address where it stands as written: a web page, a profile, a member's own field.
    ...[...places].filter((place) => place.length >= 4).map((address) => ({ id: p.id, address })),
    // A word or two may be a name ("Zenobia"), which a text inflects.
    ...own.filter((value) => /^\p{L}{2,30}(?:[ -]\p{L}{2,30}){0,2}$/u.test(value)).map((name) => ({ id: p.id, name })),
  ];
}

/** Whoever wrote a reply; it may be someone else in the contact's company. */
export const writerSubjects = (r: { contactId: string; fromName: string | null; fromEmail: string }): Subject[] => [
  { id: r.contactId, name: r.fromName ?? nameInAddress(r.fromEmail), email: r.fromEmail },
  ...ownDomain(r.fromEmail).map((address) => ({ id: r.contactId, address })),
];

/** The names of everyone in the team, former members too, and on every mailbox. Their addresses any text is searched for. */
export async function teamSubjects(): Promise<Subject[]> {
  const rows = await db.select({ name: user.name }).from(user).union(db.select({ name: mailbox.displayName }).from(mailbox));
  return rows.map(({ name }) => ({ id: "team", name }));
}

/** More people than this under one contact is somebody flooding it: its texts are then left out, not searched for each. */
const MAX_WRITERS = 40;
/** Everyone who answered for these contacts, by contact; null for one with too many. */
export async function writersOf(contactIds: string[]): Promise<Map<string, Subject[] | null>> {
  const rows = contactIds.length
    ? await db
        .selectDistinct({ contactId: reply.contactId, fromName: reply.fromName, fromEmail: reply.fromEmail })
        .from(reply)
        .where(inArray(reply.contactId, contactIds))
        .orderBy(asc(reply.contactId), asc(reply.fromEmail), asc(reply.fromName))
    : [];
  const byContact = Map.groupBy(rows, (r) => r.contactId);
  return new Map(contactIds.map((id) => [id, (byContact.get(id)?.length ?? 0) > MAX_WRITERS ? null : (byContact.get(id) ?? []).flatMap(writerSubjects)]));
}

/** Letters without marks and invisible characters, so that a name compares like in the library. */
const plain = (value: string) => value.normalize("NFD").replace(/[\p{M}\p{Cf}]/gu, "").replaceAll("ł", "l").replaceAll("Ł", "L").toLowerCase();
/**
 * Those of the team a text may mention: a word starts with the first letter of a part of the name (all that case endings
 * leave: "Olka" is Olek, "Idze" is Iga), or a longer part stands inside a word. A pattern for everyone would take seconds.
 */
function near(value: string, team: Subject[]): Subject[] {
  const folded = plain(value);
  if (/[^\x00-\x7f]/.test(folded.replace(/[^\p{L}]/gu, ""))) return team;
  const starts = new Set([...folded.matchAll(/(?<!\p{L})\p{L}/gu)].map((m) => m[0]));
  return team.filter(({ name }) => plain(name ?? "").split(/[^\p{L}]+/u).some((part) => part && (starts.has(part[0]) || (part.length >= 5 && folded.includes(part)))));
}
/** A text for an assistant, with everyone it may be about. */
export const written = (value: string | null | undefined, subjects: Subject[], team: Subject[], max?: number): Marked | null => (value ? text(value, [...subjects, ...near(value, team)], max) : null);

export const memberName = (name: string | null) => pii("OSOBA", name, null);

/** A contact's own fields. */
export function personFacts(p: Person & { title: string | null }, team: Subject[]) {
  const subjects = contactSubjects(p);
  return {
    name: pii("OSOBA", nameOf(p), p.id),
    email: pii("EMAIL", p.email, p.id),
    phone: pii("TELEFON", p.phone, p.id),
    company: company(p.company, [...subjects, ...near(p.company ?? "", team)]),
    jobTitle: written(p.title, subjects, team, 500),
    website: pii("ID", p.website, p.id),
    // A list, not an object: a member may put a person's name into the key as well.
    fields: Object.entries(p.customFields).map(([key, value]) => ({ key: written(key.replaceAll("_", " "), subjects, team), value: isPlain(key, value) ? written(value, subjects, team) : pii("ID", value, p.id) })),
  };
}
