import { z } from "zod";
import { normalized } from "@/lib/ocean/normalized";

export const STANDARD_FIELDS = ["email", "firstName", "lastName", "company", "title", "website", "phone"] as const;
export type StandardField = (typeof STANDARD_FIELDS)[number];
export const MAX_IMPORT_ROWS = 50_000;
export const MAX_CHUNK_ROWS = 500;
export const MAX_CUSTOM_FIELDS = 30;
export const MAX_VALUE_LENGTH = 500;

const folded = (s: string) =>
  normalized(s.toLowerCase(), "NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/ł/g, "l");

/** Custom field key from a CSV header: "Miasto / region" → "miasto_region". Empty when nothing usable is left. */
export function normaliseKey(header: string): string {
  return folded(header)
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);
}

const ALIASES: Record<StandardField, string[]> = {
  email: ["email", "e_mail", "mail", "adres_email", "adres_e_mail", "email_address", "e_mail_address", "poczta"],
  firstName: ["imie", "first_name", "firstname", "first", "given_name"],
  lastName: ["nazwisko", "last_name", "lastname", "last", "surname", "family_name"],
  company: ["firma", "company", "company_name", "organizacja", "organization", "organisation", "nazwa_firmy"],
  title: ["stanowisko", "title", "job_title", "position", "role", "funkcja"],
  website: ["www", "website", "strona", "strona_www", "url", "web", "domain", "domena"],
  phone: ["telefon", "phone", "tel", "phone_number", "nr_telefonu", "mobile", "komorka"],
};

// Custom fields that Apollo and Google Maps fill under these keys; the contact list filters on them.
const CUSTOM_ALIASES: Record<string, string> = {
  miasto: "city",
  miejscowosc: "city",
  city: "city",
  kraj: "country",
  panstwo: "country",
  country: "country",
  branza: "industry",
  industry: "industry",
  linkedin: "linkedin",
  linkedin_url: "linkedin",
  profil_linkedin: "linkedin",
};

/** Proposed mapping for a header: a standard field, a custom key, or null (skip). */
export function guessField(header: string): { kind: "standard"; field: StandardField } | { kind: "custom"; key: string } | null {
  const key = normaliseKey(header);
  if (!key) return null;
  for (const field of STANDARD_FIELDS) if (ALIASES[field].includes(key)) return { kind: "standard", field };
  return { kind: "custom", key: CUSTOM_ALIASES[key] ?? key };
}

/** UTF-8 when the bytes are valid UTF-8 (BOM dropped), otherwise Windows-1250 as saved by Polish Excel. */
export function decodeCsv(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1250").decode(bytes);
  }
}

/**
 * A domain as DNS and mail servers write it: "żółw.pl" is "xn--w-uga1v8h.pl". Contacts, the blocklist and senders are all
 * kept and compared in this one form. What is no domain stays as it is, and is refused later.
 */
export function asciiDomain(domain: string): string {
  if (/^[\x00-\x7f]*$/.test(domain) || domain.length > 253 || /[\s/\\?#@:[\]%]/.test(domain)) return domain;
  try {
    return new URL(`http://${domain}`).hostname;
  } catch {
    return domain;
  }
}

/** An address in the form we store and compare: small letters, the domain as in DNS, without the dot of its root. */
export function normaliseEmail(value: string): string {
  const email = value.trim().toLowerCase();
  const at = email.lastIndexOf("@") + 1;
  return at ? email.slice(0, at) + asciiDomain(email.slice(at)).replace(/(?<=[^.])\.$/, "") : email;
}
/** What a search for (a part of) an address looks for in stored ones. */
export const addressQuery = (q: string) => (q.includes("@") ? normaliseEmail(q) : asciiDomain(q.trim().toLowerCase()));

/**
 * Postgres rejects NUL in text and jsonb, and jsonb rejects lone UTF-16 surrogates (left when an emoji is cut in
 * half); a failed bulk insert would also put the whole chunk in the error log.
 */
export const toStorable = (value: string) => value.replace(/\u0000/g, "").toWellFormed();

const value = z
  .string()
  .max(MAX_VALUE_LENGTH)
  .transform((s) => toStorable(s).trim() || undefined)
  .optional();
export const importRow = z.object({
  line: z.number().int().min(1),
  email: z.string().max(320).transform(toStorable),
  firstName: value,
  lastName: value,
  company: value,
  title: value,
  website: value,
  phone: value,
  custom: z
    // Same shape normaliseKey produces; a leading letter or digit also rules out "__proto__".
    .record(z.string().regex(/^[a-z0-9][a-z0-9_]{0,39}$/), z.string().max(MAX_VALUE_LENGTH).transform(toStorable))
    .refine((r) => Object.keys(r).length <= MAX_CUSTOM_FIELDS)
    .optional(),
});
export type ImportRow = z.output<typeof importRow>;
const emailSchema = z.email().max(254);
export const isValidEmail = (email: string) => emailSchema.safeParse(email).success;

/** Merges rows with the same address: first non-empty value per field wins, custom keys likewise. */
export function mergeRows<T extends { email: string; custom?: Record<string, string> }>(rows: T[]): T[] {
  const byEmail = new Map<string, T>();
  for (const row of rows) {
    const existing = byEmail.get(row.email);
    if (!existing) {
      byEmail.set(row.email, { ...row });
      continue;
    }
    for (const [k, v] of Object.entries(row) as [keyof T, T[keyof T]][]) {
      if (k !== "custom" && (existing[k] === undefined || existing[k] === "")) existing[k] = v;
    }
    if (row.custom) existing.custom = { ...row.custom, ...existing.custom };
  }
  return [...byEmail.values()];
}

/** Blocklist line: an address, or a domain written as `firma.pl` / `@firma.pl`. */
export function parseSuppressionLine(line: string): { kind: "email" | "domain"; value: string } | null {
  const v = line.trim().toLowerCase().replace(/^["']|["']$/g, "");
  if (!v) return null;
  if (v.includes("@") && !v.startsWith("@")) {
    const email = normaliseEmail(v);
    return isValidEmail(email) ? { kind: "email", value: email } : null;
  }
  const domain = asciiDomain(v.replace(/^@/, ""));
  return isDomain(domain) ? { kind: "domain", value: domain } : null;
}
const isDomain = (v: string) => v.length <= 253 && /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(v);

// A formula where a cell starts, also a cell the reader makes itself: with other separators than ours, the quotes no longer
// hold the text together.
const FORMULA = /(?<=(?:^|[;\t\r\n,])[\s"]*)[=+\-@]/g;

/** One CSV cell: quoted; what a spreadsheet would run as a formula gets a `'` before it. */
export function csvCell(value: string | null | undefined): string {
  const safe = (value ?? "").replace(FORMULA, "'$&").replace(/^[\t\r]/, "'$&");
  return `"${safe.replace(/"/g, '""')}"`;
}

/** Semicolon-separated with a UTF-8 BOM, so Polish Excel opens it with the right columns and characters. */
export function toCsv(rows: (string | null | undefined)[][]): string {
  return `\uFEFF${rows.map((row) => row.map(csvCell).join(";")).join("\r\n")}\r\n`;
}
