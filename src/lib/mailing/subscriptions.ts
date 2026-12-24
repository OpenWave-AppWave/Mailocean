import { and, eq, inArray, isNull, lt, not, or, sql, type SQLWrapper } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { contact, subscription, suppression } from "@/db/schema";
import type { Executor } from "@/lib/db";

// What every part of the app needs to know of newsletters: who still gets them, and that a "no" said anywhere ends them.

/** Another app deleted this person and asks whether we do: until a member decides, nothing goes to them. */
export const erasureAsked = sql`exists (select 1 from ocean_proposal p where p.subject_id = "contact"."id"::text and p.kind = 'erasure' and p.state in ('pending', 'expired'))`;

/**
 * Whether a subscriber gets the list's newsletters now. A blocked domain always stops them; a block of the address unless
 * they confirmed their sign-up themselves later: that is their own wish, and cold mail stays stopped. The confirmation
 * also shows that the address works, whatever cold mail knows of it.
 */
export const mayGetSql = sql<boolean>`("subscription"."status" = 'active' and ("contact"."email_status" = 'valid' or "subscription"."confirmed_at" is not null) and not ${erasureAsked}
  and split_part("contact"."email", '@', 2) not in (select s.value from ${suppression} s where s.kind = 'domain')
  and not exists (select 1 from ${suppression} s where s.kind = 'email' and s.value = "contact"."email" and ("subscription"."confirmed_at" is null or s.created_at >= "subscription"."confirmed_at")))`;

type Who = { contactIds?: string[]; emails?: string[] };
const ofPeople = (column: PgColumn, { contactIds = [], emails = [] }: Who) =>
  or(contactIds.length ? inArray(column, contactIds) : undefined, emails.length ? sql`${column} in (select c.id from ${contact} c where c.email = any(${sql.param(emails)}))` : undefined);

/** Newsletters and series of every brand end for them. `at`: when they said so; a sign-up they confirmed after that stands. */
export async function endSubscriptions(on: Executor, who: Who, at = new Date()) {
  if (!who.contactIds?.length && !who.emails?.length) return;
  await on
    .update(subscription)
    .set({ status: "unsubscribed", unsubscribedAt: new Date() })
    .where(and(eq(subscription.status, "active"), ofPeople(subscription.contactId, who), or(isNull(subscription.confirmedAt), lt(subscription.confirmedAt, at))));
}

/** They confirmed a sign-up themselves after `at`: what they said before that does not count for newsletters. */
export const confirmedSince = (contactId: SQLWrapper, at: Date) => sql<boolean>`exists (select 1 from ${subscription} n where n.contact_id = ${contactId} and n.confirmed_at >= ${sql.param(at, subscription.confirmedAt)})`;

/**
 * They said themselves that they want no more of our mail: that also stands for lists they were never on. `answer`: in a
 * reply, whose category a member may correct; then it must not take the place of a "no" said in another way.
 */
export async function decline(on: Executor, who: Who, at = new Date(), answer = false) {
  if (!who.contactIds?.length && !who.emails?.length) return;
  const said = sql.param(at, contact.declinedAt);
  // The contact before its subscriptions, like everybody else.
  await on
    .update(contact)
    .set({ declinedAt: answer ? sql`coalesce(${contact.declinedAt}, ${said})` : sql`${said}` })
    .where(and(ofPeople(contact.id, who), not(confirmedSince(contact.id, at))));
  await endSubscriptions(on, who, at);
}

/** Those a key signed up with its word for their consent, who never confirmed anything themselves. */
const unconfirmedOf = (key: SQLWrapper) => sql`n.origin_id = ${key} and n.status = 'active' and n.confirmed_at is null`;
/** How many, for a row of `api_key`. */
export const signupsOf = sql<number>`(select count(*)::int from ${subscription} n where ${unconfirmedOf(sql`"api_key"."id"`)})`;
export const endSignupsOf = (on: Executor, keyId: string) => on.execute(sql`update ${subscription} n set status = 'unsubscribed', unsubscribed_at = now() where ${unconfirmedOf(sql`${keyId}`)}`);
