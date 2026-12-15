import { asc, ilike, or, sql } from "drizzle-orm";
import { z } from "zod";
import { campaign, contact, mailbox } from "@/db/schema";
import { toStorable } from "@/lib/contact-import";
import { db } from "@/lib/db";

const PER_KIND = 5;

/** The palette's query: 2-100 characters after trimming; NUL and broken surrogates would make Postgres refuse it. */
export const searchQuery = z.string().transform(toStorable).pipe(z.string().trim().min(2).max(100));

export type SearchResults = {
  contacts: { id: string; email: string; name: string | null }[];
  campaigns: { id: string; name: string }[];
  mailboxes: { id: string; email: string }[];
};

/** Up to five contacts (email or full name), campaigns (name) and mailboxes (email) containing `q`. */
export async function searchAll(q: string): Promise<SearchResults> {
  const pattern = `%${q.replace(/[\\%_]/g, "\\$&")}%`;
  const name = sql<string | null>`nullif(concat_ws(' ', ${contact.firstName}, ${contact.lastName}), '')`;
  const [contacts, campaigns, mailboxes] = await Promise.all([
    db
      .select({ id: contact.id, email: contact.email, name })
      .from(contact)
      .where(or(ilike(contact.email, pattern), sql`${name} ilike ${pattern}`))
      .orderBy(asc(contact.email))
      .limit(PER_KIND),
    db.select({ id: campaign.id, name: campaign.name }).from(campaign).where(ilike(campaign.name, pattern)).orderBy(asc(campaign.name)).limit(PER_KIND),
    db.select({ id: mailbox.id, email: mailbox.email }).from(mailbox).where(ilike(mailbox.email, pattern)).orderBy(asc(mailbox.email)).limit(PER_KIND),
  ]);
  return { contacts, campaigns, mailboxes };
}
