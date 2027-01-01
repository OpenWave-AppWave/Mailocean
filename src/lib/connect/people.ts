import { and, asc, inArray, ne } from "drizzle-orm";
import { mailbox, reply, user } from "@/db/schema";
import { db } from "@/lib/db";
import { normalized } from "@/lib/ocean/normalized";
import { company, type Marked, pii, type Subject, text } from "@/lib/ocean/pii";
import { isFreeMailDomain } from "@/lib/reply-parse";
import { trimEnd } from "@/lib/trim-end";
import type { PersonRow } from "./reads";

// Whose data may stand in a text an AI assistant sees: the contact, whoever wrote from another address, the team and the
// names on its mailboxes. Reading tools and proposals must use the same lists (`text`, `unmaskFor`).

export type Person = Pick<PersonRow, "id" | "email" | "firstName" | "lastName" | "company" | "phone" | "website" | "customFields">;

export const nameOf = (p: Pick<Person, "firstName" | "lastName">) => [p.firstName, p.lastName].filter(Boolean).join(" ") || null;

// Fields whose content says nothing about who the person is. Every other custom field is a token: members name them freely.
const PLACE_FIELD = /^(?:city|miasto|miejscowosc|town|country|kraj|state|region|wojewodztwo|industry|branza|timezone|source)$/;
const NUMBER_FIELD = /^(?:source_date|company_size|employees|size|rating|reviews)$/;
/** Fields that hold a person's name, which texts inflect. Any other field is hidden where it stands as written. */
const NAME_FIELD = /imi|imie|nazwisk|name|person|osob|contact|kontakt|owner|wlasciciel|prezes|ceo|dyrektor|manager|asystent|zona|maz(?:$|_)|partner/;
/** A place, an industry or a number. A street with a number or a profile in such a field is personal all the same. */
const isPlain = (key: string, value: string) => (PLACE_FIELD.test(key) && !/[\d/@]/.test(value)) || (NUMBER_FIELD.test(key) && /^[\d\s.,+<>–-]{1,30}$/.test(value));

const SHARED_SITE = /(?:^|\.)((?:linkedin|facebook|fb|instagram|x|twitter|tiktok|youtube|google|pinterest|behance|github|t)\.[a-z.]{2,6})$/i;
/**
 * How a web address may stand in a text: as saved but without the scheme, the site alone, and on a site many people share
 * every step of the path on the site's own name ("facebook.com/jkow92" of "m.facebook.com/jkow92/about") and the profile.
 */
function addresses(value: string): string[] {
  const saved = value.trim().replace(/^https?:\/\//i, "").replace(/^www\./i, "");
  const bare = trimEnd(saved.split(/[?#]/)[0], "/");
  const [host, ...path] = bare.split("/").filter(Boolean);
  if (!host || !/^[^\s@]+\.\p{L}{2,}$/u.test(host)) return [value.trim()];
  const site = SHARED_SITE.exec(host)?.[1];
  if (!site) return [saved, bare, host];
  const steps = path.slice(0, 5).map((_, i) => [site, ...path.slice(0, i + 1)].join("/")).filter((step) => !GENERIC.test(step));
  const id = /[?&]id=(\d{5,})/.exec(saved)?.[1];
  return [saved, ...(id ? [id] : []), ...steps, ...path.filter((part) => part.length >= 5 && !GENERIC.test(part))];
}
const GENERIC = /(?:^|\/)(?:in|pub|company|people|pages|groups|user|channel|c|about|posts|photos|videos|details|experience|profile\.php)$/i;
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
    ...Object.entries(p.customFields)
      .filter(([key, value]) => NAME_FIELD.test(key) && /^\p{L}{2,30}(?:[ -]\p{L}{2,30}){0,2}$/u.test(value.trim()))
      .map(([, name]) => ({ id: p.id, name: name.trim() })),
  ];
}

/** Whoever wrote a reply; it may be someone else in the contact's company. Where the From names several, each of them. */
export const writerSubjects = (r: { contactId: string; fromName: string | null; fromEmail: string }): Subject[] => {
  const each = r.fromEmail.split(/[\s<>,;:"()[\]]+/).map((part) => part.replace(/^'|'$/g, "")).filter((part) => part.includes("@"));
  return (each.length ? each : [r.fromEmail]).flatMap((email) => [{ id: r.contactId, name: r.fromName ?? nameInAddress(email), email }, ...ownDomain(email).map((address) => ({ id: r.contactId, address }))]);
};

/** The names of everyone in the team, former members too, and on every mailbox. Their addresses any text is searched for. */
export async function teamSubjects(): Promise<Subject[]> {
  const rows = await db.select({ name: user.name }).from(user).union(db.select({ name: mailbox.displayName }).from(mailbox));
  return rows.map(({ name }) => ({ id: "team", name }));
}

/** More people than this under one contact is somebody flooding it: its texts are then left out, not searched for each. */
const MAX_WRITERS = 20;
/** Everyone who answered for these contacts, by contact; null for one with too many. */
export async function writersOf(contactIds: string[]): Promise<Map<string, Subject[] | null>> {
  const rows = contactIds.length
    ? await db
        .selectDistinct({ contactId: reply.contactId, fromName: reply.fromName, fromEmail: reply.fromEmail })
        .from(reply)
        // Spam is shown to no app, and forged names there must not hide the answers.
        .where(and(inArray(reply.contactId, contactIds), ne(reply.kind, "junk")))
        .orderBy(asc(reply.contactId), asc(reply.fromEmail), asc(reply.fromName))
    : [];
  const byContact = Map.groupBy(rows, (r) => r.contactId);
  return new Map(contactIds.map((id) => [id, (byContact.get(id)?.length ?? 0) > MAX_WRITERS ? null : (byContact.get(id) ?? []).flatMap(writerSubjects)]));
}

/** Letters without marks and invisible characters, so that a name compares like in the library. */
const plain = (value: string) => normalized(value, "NFD").replace(/[\p{M}\p{Cf}]/gu, "").replaceAll("ł", "l").replaceAll("Ł", "L").toLowerCase();
/**
 * Those of `people` a text may mention: a word starts with the first letter of a part of the name (all that case endings
 * leave: "Olka" is Olek, "Idze" is Iga), or a longer part stands inside a word. Looking for one name takes a millisecond,
 * and a page of answers has thousands. Emails need no names here: the library finds every one by its look.
 */
function near(value: string, people: Subject[]): Subject[] {
  const folded = plain(value);
  if (/[^\x00-\x7f]/.test(folded.replace(/[^\p{L}]/gu, ""))) return people;
  const starts = new Set([...folded.matchAll(/(?<!\p{L})\p{L}/gu)].map((m) => m[0]));
  return people.filter(({ name }) => plain(name ?? "").split(/[^\p{L}]+/u).some((part) => part && (starts.has(part[0]) || (part.length >= 5 && folded.includes(part)))));
}
/** Everyone a text may be about; a contact itself and its addresses always. */
export const about = (value: string, subjects: Subject[], team: Subject[]) => {
  const always = subjects.filter((s) => s.address || s.company !== undefined);
  return [...always, ...near(value, [...subjects.filter((s) => !always.includes(s)), ...team])];
};
/** A text for an assistant. */
export const written = (value: string | null | undefined, subjects: Subject[], team: Subject[], max?: number): Marked | null => (value ? text(value, about(value, subjects, team), max) : null);

export const memberName = (name: string | null) => pii("OSOBA", name, null);

/** What a contact is known by. `subjects`: everyone its texts may be about, itself first; null when they are too many. */
export function personFacts(p: Person & { title: string | null }, subjects: Subject[] | null, team: Subject[]) {
  return {
    name: pii("OSOBA", nameOf(p), p.id),
    email: pii("EMAIL", p.email, p.id),
    phone: pii("TELEFON", p.phone, p.id),
    company: subjects ? company(p.company, about(p.company ?? "", subjects, team)) : pii("FIRMA", p.company, p.id),
    jobTitle: subjects && written(p.title, subjects, team, 500),
    website: pii("ID", p.website, p.id),
  };
}

/** A contact's own fields: a list, not an object, because a member may put a person's name into the key as well. */
export const fieldFacts = (p: Person, subjects: Subject[], team: Subject[]) =>
  Object.entries(p.customFields).map(([key, value]) => ({ key: written(key.replaceAll("_", " "), subjects, team), value: isPlain(key, value) ? written(value, subjects, team) : pii("ID", value, p.id) }));
