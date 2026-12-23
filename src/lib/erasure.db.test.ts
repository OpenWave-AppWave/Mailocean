import { randomBytes, randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { PgBoss } from "pg-boss";
import { afterAll, expect, it } from "vitest";
import { appConnection, campaignContact, contact, contactNote, enrichment, externalRef, leadTask, mailingList, mapsSearch, memberMessage, oceanOutbox, oceanProposal, outgoingMail, personalization, piiToken, piiTokenRef, reply, sentMessage, signupRequest, subscription, unsubscribeLink, valueDraft } from "@/db/schema";
import { createCampaign } from "@/lib/campaigns";
import { createContact, createList, deleteContacts } from "@/lib/contacts";
import { db } from "@/lib/db";
import { DEFAULT_LOOK } from "@/lib/mailing/brand-look";
import { saveBrand } from "@/lib/mailing/brands";
import { createMember } from "@/lib/team";
import { safely } from "@/worker/safely";

afterAll(() => db.$client.end());

/**
 * Where a deleted person's data may stay, each for a reason. Anything else in the whole database is a leak: a new table or
 * column that keeps a copy has to be cleared by `deleteContacts`, or explained here.
 */
const STAYS = [
  // What somebody else wrote to us, naming them: it is that other person's mail.
  "reply.body",
];

it("a deleted person is nowhere else in the database", async () => {
  const letters = randomBytes(5).toString("hex").replace(/\d/g, (d) => "ghijklmnop"[Number(d)]);
  const last = `Erasowa${letters}`;
  const digits = `6${String(randomBytes(4).readUInt32BE()).padStart(8, "0").slice(-8)}`;
  const [email, phone] = [`zenobia.${letters}@klient.example`, `+48 ${digits.slice(0, 3)} ${digits.slice(3, 6)} ${digits.slice(6)}`];
  const name = `Zenobia ${last}`;
  const member = await createMember(`erasure.${letters.slice(0, 5)}@db-test.example`, "Anna Testowa", `db-test-${randomBytes(8).toString("hex")}`);
  if (!member.ok) throw new Error(member.error);
  const list = await createList(member.userId, `Lista ${randomUUID()}`);
  const made = await createCampaign(member.userId, `Kampania ${randomUUID()}`, null);
  if (!list.ok || !made.ok) throw new Error("setup");
  const valid = async (domains: Iterable<string>) => new Map([...domains].map((d) => [d, true]));
  const [them, colleague] = await Promise.all(
    [{ email, firstName: "Zenobia", lastName: last, phone, custom: { linkedin: `linkedin.com/in/${last}` } }, { email: `inny.${randomBytes(4).toString("hex")}@example.com` }].map(async (values) => {
      const created = await createContact(member.userId, { ...values, listIds: [list.id] }, valid);
      if (!created.ok) throw new Error(created.error);
      return created.id;
    }),
  );
  const base = { campaignId: made.id, contactId: them };
  const [{ id: enrolment }] = await db.insert(campaignContact).values({ ...base, threadSubject: `Pytanie do ${name}` }).returning({ id: campaignContact.id });
  const [{ id: sent }] = await db.insert(sentMessage).values({ ...base, campaignContactId: enrolment, stepIndex: 0, messageId: `<${randomUUID()}@mo.example>`, subject: name, body: `Dzień dobry ${name}`, status: "sent", toEmail: email }).returning({ id: sentMessage.id });
  await db.insert(unsubscribeLink).values({ contactId: them, email });
  const answer = { fromName: name, subject: "Re", kind: "reply" as const, receivedAt: new Date() };
  const [{ id: said }] = await db.insert(reply).values({ ...answer, ...base, sentMessageId: sent, messageId: `<${randomUUID()}@k.example>`, fromEmail: email, body: `Mój numer: ${phone}`, summary: `${name} prosi o telefon` }).returning({ id: reply.id });
  await db.insert(reply).values({ ...answer, fromName: "Kolega", contactId: colleague, messageId: `<${randomUUID()}@k.example>`, fromEmail: "kolega@example.com", body: `Proszę pisać do: ${email}` });
  await db.insert(memberMessage).values({ ...base, id: randomUUID(), replyId: said, messageId: `<${randomUUID()}@mo.example>`, toEmail: email, subject: "Re", body: `Pani ${name}`, status: "sent" });
  await db.insert(valueDraft).values({ ...base, replyId: said, body: `Dzień dobry ${name}` });
  await db.insert(contactNote).values({ contactId: them, authorId: member.userId, body: phone });
  await db.insert(leadTask).values({ contactId: them, createdById: member.userId, title: `Zadzwonić do ${name}`, dueOn: "2026-12-24" });
  await db.insert(enrichment).values({ contactId: them, source: "linkedin_person", status: "ok", target: last, data: { headline: name } });
  await db.insert(personalization).values({ ...base, status: "ready", line: `Gratulacje, ${name}`, setBy: "ai" });
  // A colleague of theirs from the same search stays in it.
  const place = (title: string, emails: string[]) => ({ placeId: randomUUID(), name: title, emails, phone: emails.includes(email) ? phone : "" }) as never;
  const [{ id: search }] = await db.insert(mapsSearch).values({ input: { terms: ["biuro"], location: "Kraków" } as never, status: "done", maxUsd: 1, results: [place(name, [email]), place("Biuro", ["biuro@example.com"])] }).returning({ id: mapsSearch.id });
  // A message a site sent them, long gone.
  const brandOfOurs = await saveBrand(member.userId, null, { name: `Marka ${randomUUID()}`, website: null, logoId: null, look: DEFAULT_LOOK, locale: "pl", company: null, address: null, privacyUrl: null, linkDomains: [] });
  if (!brandOfOurs.ok) throw new Error("setup");
  await db.insert(outgoingMail).values({ id: randomUUID(), brandId: brandOfOurs.id, toEmail: email, status: "sent" });
  const [{ id: newsletter }] = await db.insert(mailingList).values({ brandId: brandOfOurs.id, name: "Nowości" }).returning({ id: mailingList.id });
  await db.insert(subscription).values({ listId: newsletter, contactId: them, source: "member", consentAt: new Date(), consentText: `Zgoda: ${name}` });
  await db.insert(signupRequest).values({ listId: newsletter, email, firstName: name, consentText: "Tak", tokenHash: randomUUID(), expiresAt: new Date(Date.now() + 86_400_000) });
  const connectionId = randomUUID();
  await db.insert(appConnection).values({ id: connectionId, app: "hydrophone", baseUrl: "https://crm.example", state: "closed" });
  await db.insert(externalRef).values({ connectionId, remoteType: "person", remoteId: randomUUID(), localType: "contact", localId: them, status: { name } });
  await db.insert(oceanOutbox).values({ connectionId, type: "record.send", subjectType: "contact", subjectId: them, params: { target: { pipelineId: "p", stageId: "s", ownerId: null }, replyId: said }, origin: "mailocean", occurredAt: new Date(), nextAttemptAt: new Date() });
  await db.insert(oceanProposal).values({ source: "mcp", sourceId: randomUUID(), sourceName: "Claude", kind: "lead", subjectType: "contact", subjectId: them, params: { note: name }, expiresAt: new Date(Date.now() + 86_400_000) });
  const token = `p_${letters}`;
  await db.insert(piiToken).values({ token, kind: "person", valueHmac: randomUUID(), valueEnc: "x" });
  await db.insert(piiTokenRef).values({ token, subject: them });

  // A job that fails while it handles them, as the worker runs it: pg-boss keeps the errors of failed jobs in its own schema.
  const boss = new PgBoss({ connectionString: process.env.DATABASE_URL!, supervise: false, schedule: false });
  await boss.start();
  await boss.createQueue("erasure", { retryLimit: 0 });
  const fails = Object.assign(new Error(`Key (email)=(${email}) already exists.`), { code: "23505", detail: name, cause: new Error(phone) });
  await boss.work("erasure", { pollingIntervalSeconds: 0.5 }, safely(async () => Promise.reject(fails)));
  const job = (await boss.send("erasure", { contactId: them }))!;
  await expect.poll(async () => (await boss.getJobById("erasure", job))?.output, { timeout: 10_000 }).toMatchObject({ message: "Error (23505)" });
  await boss.stop({ graceful: false });

  const where = async () => {
    const { rows } = await db.execute<{ s: string; t: string; c: string }>(sql`select table_schema as s, table_name as t, column_name as c from information_schema.columns where table_schema not in ('pg_catalog', 'information_schema') and data_type in ('text', 'character varying', 'jsonb', 'json', 'ARRAY') order by 1, 2, 3`);
    expect(new Set(rows.map((r) => r.s))).toEqual(new Set(["drizzle", "pgboss", "public"]));
    const found: string[] = [];
    for (const { s, t, c } of rows) {
      const column = sql`${sql.identifier(c)}::text`;
      const { rows: hits } = await db.execute(sql`select 1 from ${sql.identifier(s)}.${sql.identifier(t)} where ${column} ilike any(${sql.param([`%${last}%`, `%${email}%`])}::text[]) or regexp_replace(${column}, '\\D', '', 'g') like ${`%${digits}%`} limit 1`);
      if (hits.length) found.push(`${s === "public" ? "" : `${s}.`}${t}.${c}`);
    }
    return found;
  };
  // The scan sees every kind of place filled above.
  expect(await where()).toEqual(expect.arrayContaining(["contact.custom_fields", "contact.email", "contact.phone", "contact_note.body", "enrichment.data", "external_ref.status", "lead_task.title", "maps_search.results", "member_message.to_email", "ocean_proposal.params", "outgoing_mail.to_email", "personalization.line", "reply.summary", "sent_message.to_email", "signup_request.email", "signup_request.first_name", "subscription.consent_text", "unsubscribe_link.email", "value_draft.body"]));
  expect(await deleteContacts(member.userId, [them], false)).toBe(1);
  expect(await where()).toEqual(STAYS);
  expect((await db.select({ results: mapsSearch.results }).from(mapsSearch).where(eq(mapsSearch.id, search)))[0].results.map((p) => p.name)).toEqual(["Biuro"]);
  expect(await db.$count(contact, eq(contact.id, colleague))).toBe(1);
  expect(await db.$count(piiToken, eq(piiToken.token, token))).toBe(0);
  // Other test files clear these tables and expect no links left.
  await db.delete(externalRef).where(eq(externalRef.connectionId, connectionId));
  await db.delete(appConnection).where(eq(appConnection.id, connectionId));
});
