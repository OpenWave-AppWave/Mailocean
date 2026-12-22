import { and, eq, inArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import { contact, mailbox, piiToken, piiTokenRef, user } from "@/db/schema";
import { db, type Tx, withoutQueryValues } from "@/lib/db";
import { findTokens, newToken, piiHmac, type PiiStore, type PiiValue } from "@/lib/ocean/pii";
import { decryptSecret, derivedKeys, encryptSecret } from "@/lib/secrets";

const aad = (token: string) => `pii_token:${token}:value`;
const TRIES = 5;

/** The tokens of values, made where missing and linked to the people they belong to. */
async function issue(values: PiiValue[]): Promise<Map<string, string>> {
  // In one order, so that two answers about the same people cannot wait for each other.
  const byHmac = new Map([...values].sort((a, b) => a.hmac.localeCompare(b.hmac)).map((v) => [v.hmac, v]));
  const people = [...new Set(values.flatMap(({ subject }) => (z.uuid().safeParse(subject).success ? [subject as string] : [])))];
  return db.transaction(async (tx) => {
    if (people.length) {
      // Holds back an erasure until the links are stored; a contact erased since it was read gets no token.
      const live = await tx.select({ id: contact.id }).from(contact).where(inArray(contact.id, people)).orderBy(contact.id).for("key share");
      if (live.length !== people.length) throw new Error("a contact was erased meanwhile");
    }
    const tokens = new Map<string, string>();
    for (let i = 0; tokens.size < byHmac.size; i++) {
      if (i === TRIES) throw new Error("no free token");
      const missing = [...byHmac.values()].filter((v) => !tokens.has(v.hmac));
      if (i > 0) {
        const rows = missing.map((v) => ({ token: newToken(v.kind), v }));
        // A conflict is a value someone else just stored, or a token already taken: the next round tells.
        await tx.insert(piiToken).values(rows.map(({ token, v }) => ({ token, kind: v.kind, valueHmac: v.hmac, valueEnc: encryptSecret(v.value, aad(token)) }))).onConflictDoNothing();
      }
      const found = await tx.select({ token: piiToken.token, hmac: piiToken.valueHmac }).from(piiToken).where(inArray(piiToken.valueHmac, missing.map((v) => v.hmac)));
      for (const row of found) tokens.set(row.hmac, row.token);
    }
    // Only contacts: a link is for deleting a person's data. In pieces, because a query takes 65,535 parameters.
    const refs = values.flatMap((v) => (v.subject && people.includes(v.subject) ? [{ token: tokens.get(v.hmac) as string, subject: v.subject }] : []));
    refs.sort((a, b) => a.token.localeCompare(b.token) || a.subject.localeCompare(b.subject));
    for (let from = 0; from < refs.length; from += 5000) await tx.insert(piiTokenRef).values(refs.slice(from, from + 5000)).onConflictDoNothing();
    return tokens;
  });
}

async function reveal(tokens: string[]): Promise<Map<string, string>> {
  if (!tokens.length) return new Map();
  const rows = await db.select({ token: piiToken.token, value: piiToken.valueEnc }).from(piiToken).where(inArray(piiToken.token, tokens));
  return new Map(rows.map((r) => [r.token, decryptSecret(r.value, aad(r.token))]));
}

/** Again once when a contact with the same company was deleted at that very moment: its token is made anew. */
const issueSafely = (values: PiiValue[]) =>
  issue(values).catch((error: unknown) => {
    const { code } = (error instanceof Error && error.cause ? error.cause : {}) as { code?: string };
    // Deadlock, or a link to a token just deleted.
    if (code !== "40P01" && code !== "23503") throw error;
    return issue(values);
  });

/**
 * With the contacts being deleted: every token of theirs, also one made from a text about someone else, which knows them
 * by the value alone. Locked in one order, like `issue` takes them.
 */
export async function deleteTokensOf(tx: Tx, people: { id: string; email: string; phone: string | null; firstName: string | null; lastName: string | null }[]) {
  const hmacs = derivedKeys("pii_token").flatMap((key) =>
    people.flatMap((p) => [piiHmac(key, "EMAIL", p.email), ...(p.phone ? [piiHmac(key, "TELEFON", p.phone)] : []), ...[[p.firstName, p.lastName].filter(Boolean).join(" ")].filter(Boolean).map((name) => piiHmac(key, "OSOBA", name))]),
  );
  const linked = tx.select({ token: piiTokenRef.token }).from(piiTokenRef).where(sql`${piiTokenRef.subject} = any(${sql.param(people.map((p) => p.id))})`);
  const found = await tx.select({ token: piiToken.token }).from(piiToken).where(or(inArray(piiToken.token, linked), sql`${piiToken.valueHmac} = any(${sql.param(hmacs)})`)).orderBy(piiToken.token).for("update");
  if (found.length) await tx.delete(piiToken).where(sql`${piiToken.token} = any(${sql.param(found.map((f) => f.token))})`);
}

export const tokens: { store: PiiStore; readonly hmacKey: Buffer } = {
  store: { issue: (values) => withoutQueryValues(issueSafely(values)), reveal: (list) => withoutQueryValues(reveal(list)) },
  get hmacKey() {
    return derivedKeys("pii_token")[0];
  },
};

/** For a signed-in member only: the text with the values back, and how many tokens stand for nobody any more. */
export async function decodeTokens(text: string): Promise<{ text: string; unknown: number }> {
  const found = findTokens(text);
  const values = await tokens.store.reveal(found);
  return { text: found.reduce((all, token) => all.replaceAll(token, () => values.get(token) ?? token), text), unknown: found.length - values.size };
}

/** Whether each token is this contact's, or the name of someone in the team or on a mailbox (K22). */
export async function tokensInPlace(list: string[], contactId: string): Promise<boolean> {
  if (!list.length) return true;
  const linked = await db.select({ token: piiTokenRef.token }).from(piiTokenRef).where(and(eq(piiTokenRef.subject, contactId), inArray(piiTokenRef.token, list)));
  const own = new Set(linked.map((r) => r.token));
  const rest = list.filter((token) => !own.has(token));
  if (!rest.length) return true;
  const team = await db.select({ name: user.name }).from(user).union(db.select({ name: mailbox.displayName }).from(mailbox));
  const names = team.flatMap(({ name }) => derivedKeys("pii_token").map((key) => piiHmac(key, "OSOBA", name)));
  const known = await db.select({ token: piiToken.token }).from(piiToken).where(and(inArray(piiToken.token, rest), sql`${piiToken.valueHmac} = any(${sql.param(names)})`));
  return known.length === rest.length;
}
