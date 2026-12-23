import { and, count, desc, eq, inArray, isNotNull, isNull, lte, notInArray, or, sql } from "drizzle-orm";
import { accountEvent, brand, brandSender, contact, mailClick, mailingList, mailLink, mailTemplate, newsletter, newsletterImage, newsletterList, outgoingMail, sendingDomain, subscription } from "@/db/schema";
import { toDisplayName } from "@/lib/compose-message";
import { db, type Executor, type Tx } from "@/lib/db";
import type { DnsCheck } from "@/lib/domain-auth";
import { erasedAmong } from "@/lib/erased-address";
import { unsubscribeLinkFor, unsubscribeLinks } from "@/lib/sending";
import { type Allowed, isForeignKeyViolation, type Result } from "@/lib/team";
import { toSubjectLine } from "@/lib/template";
import { clickUrl } from "./clicks";
import { imagesOf } from "./content";
import type { Payload } from "./queue";
import { clickPlace, fill, renderMail, UNSUBSCRIBE } from "./render";
import { decline, mayGetSql } from "./subscriptions";
import { CONTACT_VARIABLES, type Content, knownVariables, makeContent, publicImageUrl, publishImages, renderBrand } from "./templates";

const MAX_DRAFTS = 200;
export type NewsletterInput = Content & { name: string; listIds: string[] };
type Refusal = { ok: false; error: string; name?: string };

/** The people on the newsletter's lists who may get it now, each once. */
const audience = (id: string) => sql`from ${subscription} join ${contact} on ${contact.id} = ${subscription.contactId}
  where ${subscription.listId} in (select l.list_id from ${newsletterList} l where l.newsletter_id = ${id}::uuid) and ${mayGetSql}`;

// ---- Drafts

/** Starts a draft from one of the brand's templates, or from another newsletter. */
export async function createNewsletter(memberId: string, from: { templateId: string } | { copyOf: string }, name: string, allowed: Allowed): Promise<Result<{ id: string }>> {
  return db.transaction(async (tx): Promise<Result<{ id: string }>> => {
    if (!(await allowed(tx))) return { ok: false, error: "unauthorized" };
    const [source] =
      "templateId" in from
        ? await tx.select({ brandId: mailTemplate.brandId, subject: mailTemplate.subject, preheader: mailTemplate.preheader, doc: mailTemplate.doc }).from(mailTemplate).where(and(eq(mailTemplate.id, from.templateId), eq(mailTemplate.kind, "marketing")))
        : await tx.select({ brandId: newsletter.brandId, subject: newsletter.subject, preheader: newsletter.preheader, doc: newsletter.doc }).from(newsletter).where(eq(newsletter.id, from.copyOf));
    if (!source) return { ok: false, error: "not_found" };
    if ((await tx.$count(newsletter, and(eq(newsletter.brandId, source.brandId), eq(newsletter.status, "draft")))) >= MAX_DRAFTS) return { ok: false, error: "too_many_newsletters" };
    const [row] = await tx.insert(newsletter).values({ ...source, name, createdById: memberId }).returning({ id: newsletter.id });
    const images = imagesOf(source.doc);
    if (images.length) await tx.insert(newsletterImage).values(images.map((mediaId) => ({ newsletterId: row.id, mediaId })));
    // With one list there is nothing to choose.
    const lists = await tx.select({ id: mailingList.id }).from(mailingList).where(eq(mailingList.brandId, source.brandId)).limit(2);
    if (lists.length === 1) await tx.insert(newsletterList).values({ newsletterId: row.id, listId: lists[0].id });
    return { ok: true, id: row.id };
  });
}

/** The newsletter as a draft, held to the end. Its brand first, as everywhere: its look may change at the same moment. The weaker lock lets the brand's transactional mail in. */
async function holdDraft(tx: Tx, id: string) {
  const [found] = await tx.select({ brandId: newsletter.brandId }).from(newsletter).where(eq(newsletter.id, id));
  if (!found) return null;
  await tx.select({ id: brand.id }).from(brand).where(eq(brand.id, found.brandId)).for("no key update");
  const [row] = await tx.select().from(newsletter).where(and(eq(newsletter.id, id), eq(newsletter.status, "draft"))).for("update");
  return row ?? null;
}

export const saveNewsletter = (id: string, input: NewsletterInput, allowed: Allowed) =>
  db.transaction(async (tx): Promise<{ ok: true } | Refusal> => {
    if (!(await allowed(tx))) return { ok: false, error: "unauthorized" };
    const row = await holdDraft(tx, id);
    const of = row && (await renderBrand(row.brandId, tx));
    if (!of) return { ok: false, error: "newsletter_not_draft" };
    const made = makeContent(of, "marketing", input, knownVariables("marketing", []));
    if (!made.ok) return made;
    if (!(await publishImages(tx, of, made.doc))) return { ok: false, error: "image_missing" };
    const lists = input.listIds.length ? await tx.select({ id: mailingList.id }).from(mailingList).where(and(inArray(mailingList.id, input.listIds), eq(mailingList.brandId, row.brandId))) : [];
    await tx.update(newsletter).set({ name: input.name, subject: input.subject, preheader: input.preheader, doc: made.doc, updatedAt: new Date() }).where(eq(newsletter.id, id));
    await tx.delete(newsletterList).where(eq(newsletterList.newsletterId, id));
    if (lists.length) await tx.insert(newsletterList).values(lists.map((list) => ({ newsletterId: id, listId: list.id })));
    await tx.delete(newsletterImage).where(eq(newsletterImage.newsletterId, id));
    const images = imagesOf(made.doc);
    if (images.length) await tx.insert(newsletterImage).values(images.map((mediaId) => ({ newsletterId: id, mediaId })));
    return { ok: true };
  });

/** Only a draft: what was sent is the record of it, and of the addresses that refused it. */
export const deleteNewsletter = (id: string, allowed: Allowed) =>
  db.transaction(async (tx): Promise<Result> => {
    if (!(await allowed(tx))) return { ok: false, error: "unauthorized" };
    const [row] = await tx.delete(newsletter).where(and(eq(newsletter.id, id), eq(newsletter.status, "draft"))).returning({ id: newsletter.id });
    return row ? { ok: true } : { ok: false, error: "newsletter_not_draft" };
  });

export async function getNewsletter(id: string) {
  const [row] = await db.select().from(newsletter).where(eq(newsletter.id, id));
  if (!row) return null;
  const lists = await db.select({ id: newsletterList.listId }).from(newsletterList).where(eq(newsletterList.newsletterId, id));
  return { ...row, listIds: lists.map((l) => l.id) };
}

// ---- What is missing before it can start

/** Everything that stops a start, and what the member confirms: how many people, from which address. */
export async function newsletterReadiness(id: string, on: Tx | typeof db = db) {
  const [row] = await on
    .select({ savedAt: newsletter.updatedAt, stoppedAt: brand.stoppedAt, company: brand.company, address: brand.address, sender: brandSender.fromEmail, senderId: brandSender.id, status: brandSender.status, autoPause: brandSender.autoPause, imapHost: brandSender.imapHost, returnsError: brandSender.returnsError, perMinute: brandSender.perMinute, dailyLimit: brandSender.dailyLimit, dns: sendingDomain.dnsCheck })
    .from(newsletter)
    .innerJoin(brand, eq(brand.id, newsletter.brandId))
    .leftJoin(brandSender, and(eq(brandSender.brandId, brand.id), eq(brandSender.stream, "marketing")))
    .leftJoin(sendingDomain, eq(sendingDomain.id, brandSender.domainId))
    .where(eq(newsletter.id, id));
  if (!row) return null;
  const lists = await on.$count(newsletterList, eq(newsletterList.newsletterId, id));
  const { rows } = await on.execute<{ people: number }>(sql`select count(distinct ${contact.id})::int as people ${audience(id)}`);
  const recipients = rows[0].people;
  const dns = row.dns as DnsCheck | null;
  const missing = [
    !lists ? "lists" : !recipients && "people",
    !row.senderId ? "sender" : (row.status !== "ok" || row.autoPause) && "senderStopped",
    // Without it nobody hears that a list is bad.
    row.senderId && (!row.imapHost || row.returnsError) && "returns",
    row.senderId && !(dns?.spf.status === "ok" && dns.dkim.status === "ok" && dns.dmarc.status === "ok") && "dns",
    !(row.company && row.address) && "footer",
    row.stoppedAt && "brandStopped",
  ].filter((what) => typeof what === "string");
  return { missing, recipients, savedAt: row.savedAt, senderId: row.senderId, sender: row.sender, perMinute: row.perMinute ?? 1, dailyLimit: row.dailyLimit ?? 1 };
}

// ---- Start and stop

class Changed extends Error {}

/**
 * Starts it, now or at a time: a row in the queue for every person who may get it, so that nobody gets it twice whatever
 * happens. `recipients` and `savedAt`: how many people and which version the member saw; when either is no longer so, they
 * are asked again.
 */
export async function startNewsletter(memberId: string, id: string, { recipients, savedAt, at }: { recipients: number; savedAt: Date; at: Date | null }, allowed: Allowed): Promise<Result> {
  try {
    return await db.transaction(async (tx): Promise<Result> => {
      if (!(await allowed(tx))) return { ok: false, error: "unauthorized" };
      const row = await holdDraft(tx, id);
      const of = row && (await renderBrand(row.brandId, tx));
      if (!of) return { ok: false, error: "newsletter_not_draft" };
      if (row.updatedAt.getTime() !== savedAt.getTime()) return { ok: false, error: "newsletter_changed" };
      const readiness = await newsletterReadiness(id, tx);
      if (!readiness || readiness.missing.length) return { ok: false, error: "newsletter_not_ready" };
      const made = makeContent(of, "marketing", row, knownVariables("marketing", []));
      if (!made.ok) return { ok: false, error: made.error };
      if (!(await publishImages(tx, of, made.doc))) return { ok: false, error: "image_missing" };
      // From here on the links lead through us, so that clicks can be counted.
      const urls: string[] = [];
      const track = (href: string) => {
        // As a header takes it: with letters outside ASCII encoded.
        const url = new URL(href).href;
        return urls.includes(url) ? urls.indexOf(url) : urls.push(url) - 1;
      };
      const { html } = renderMail({ doc: made.doc, subject: row.subject, preheader: row.preheader, brand: of, stream: "marketing", imageUrl: publicImageUrl, track });
      if (urls.length) await tx.insert(mailLink).values(urls.map((url, position) => ({ newsletterId: id, position, url })));
      const startsAt = at ?? new Date();
      await tx.update(newsletter).set({ status: "active", html, text: made.text, startsAt, startedById: memberId, updatedAt: new Date() }).where(eq(newsletter.id, id));
      // "Unproven": nobody confirmed the address, and no message of the brand ever arrived there.
      const { rowCount } = await tx.execute(sql`insert into ${outgoingMail} (id, brand_id, sender_id, kind, newsletter_id, contact_id, next_attempt_at, unproven)
        select gen_random_uuid(), ${row.brandId}::uuid, ${readiness.senderId}::uuid, 'newsletter', ${id}::uuid, p.id, ${sql.param(startsAt, outgoingMail.nextAttemptAt)},
          not p.confirmed and not exists (select 1 from ${outgoingMail} o where o.brand_id = ${row.brandId}::uuid and (o.contact_id = p.id or o.to_email = p.email) and o.status = 'sent' and o.bounce is null and o.attempted_at < now() - interval '1 day')
        from (select ${contact.id} as id, ${contact.email} as email, bool_or(${subscription.confirmedAt} is not null) as confirmed ${audience(id)} group by 1, 2) p order by p.id`);
      if (rowCount !== recipients) throw new Changed();
      await tx.insert(accountEvent).values({ type: "newsletter_started", actorId: memberId, detail: `${of.name}: ${row.name} (${recipients})` });
      return { ok: true };
    });
  } catch (error) {
    // Or somebody on the list was deleted at this moment.
    if (error instanceof Changed || isForeignKeyViolation(error)) return { ok: false, error: "audience_changed" };
    throw error;
  }
}

/** Holds back what has not left yet, or lets it go on. A message handed over at this moment still goes. */
export const pauseNewsletter = (id: string, paused: boolean, allowed: Allowed) =>
  db.transaction(async (tx): Promise<Result> => {
    if (!(await allowed(tx))) return { ok: false, error: "unauthorized" };
    const [row] = await tx.update(newsletter).set({ status: paused ? "paused" : "active", updatedAt: new Date() }).where(and(eq(newsletter.id, id), eq(newsletter.status, paused ? "active" : "paused"))).returning({ id: newsletter.id });
    return row ? { ok: true } : { ok: false, error: "newsletter_not_active" };
  });

/** For good. One of which nothing left yet becomes a draft again. */
export const stopNewsletter = (memberId: string, id: string, allowed: Allowed) =>
  db.transaction(async (tx): Promise<Result> => {
    if (!(await allowed(tx))) return { ok: false, error: "unauthorized" };
    const [row] = await tx.select({ name: newsletter.name, brand: brand.name }).from(newsletter).innerJoin(brand, eq(brand.id, newsletter.brandId)).where(and(eq(newsletter.id, id), inArray(newsletter.status, ["active", "paused"]))).for("update", { of: newsletter });
    if (!row) return { ok: false, error: "newsletter_not_active" };
    // Those being sent at this moment are held by their sender (`take`), so what is waiting here has not left.
    const waiting = await tx.select({ id: outgoingMail.id }).from(outgoingMail).where(and(eq(outgoingMail.newsletterId, id), eq(outgoingMail.status, "queued"))).for("update");
    const begun = await tx.$count(outgoingMail, and(eq(outgoingMail.newsletterId, id), or(isNotNull(outgoingMail.attemptedAt), notInArray(outgoingMail.status, ["queued", "skipped"]))));
    if (begun) {
      if (waiting.length) await tx.update(outgoingMail).set({ status: "skipped" }).where(and(eq(outgoingMail.newsletterId, id), eq(outgoingMail.status, "queued")));
      await tx.update(newsletter).set({ status: "stopped", finishedAt: new Date(), updatedAt: new Date() }).where(eq(newsletter.id, id));
    } else {
      await tx.delete(outgoingMail).where(eq(outgoingMail.newsletterId, id));
      await tx.delete(mailLink).where(eq(mailLink.newsletterId, id));
      await tx.update(newsletter).set({ status: "draft", startsAt: null, html: null, text: null, startedById: null, updatedAt: new Date() }).where(eq(newsletter.id, id));
    }
    await tx.insert(accountEvent).values({ type: "newsletter_stopped", actorId: memberId, detail: `${row.brand}: ${row.name}` });
    return { ok: true };
  });

/** Nothing of these waits any more. What came back from its server after a stop goes nowhere. */
export async function finishNewsletters() {
  await db.update(outgoingMail).set({ status: "skipped" }).where(and(eq(outgoingMail.status, "queued"), sql`${outgoingMail.newsletterId} in (select n.id from ${newsletter} n where n.status = 'stopped')`));
  await db
    .update(newsletter)
    .set({ status: "sent", finishedAt: new Date() })
    .where(and(eq(newsletter.status, "active"), lte(newsletter.startsAt, new Date()), sql`not exists (select 1 from ${outgoingMail} o where o.newsletter_id = "newsletter"."id" and o.status in ('queued', 'sending'))`));
}

// ---- One person's message

/** Asked in the very write that hands the message over: a "no", a pause or a stop until then still counts. */
export const stillWanted = sql`exists (select 1 from ${newsletter} n join ${newsletterList} l on l.newsletter_id = n.id join ${subscription} on "subscription"."list_id" = l.list_id join ${contact} on "contact"."id" = "subscription"."contact_id"
  where n.id = "outgoing_mail"."newsletter_id" and n.status = 'active' and "contact"."id" = "outgoing_mail"."contact_id" and ${mayGetSql})`;

/**
 * The message for the person of a queue row, made the moment it leaves; null when they may not get it any more: they
 * unsubscribed, were blocked, erased or deleted since the start, or their list is gone.
 */
export async function newsletterMessage(row: { id: string; newsletterId: string | null; contactId: string | null }): Promise<Payload | null> {
  if (!row.newsletterId || !row.contactId) return null;
  const [found] = await db
    .select({ person: contact, subject: newsletter.subject, html: newsletter.html, text: newsletter.text })
    .from(newsletter)
    .innerJoin(newsletterList, eq(newsletterList.newsletterId, newsletter.id))
    .innerJoin(subscription, and(eq(subscription.listId, newsletterList.listId), eq(subscription.contactId, row.contactId)))
    .innerJoin(contact, eq(contact.id, subscription.contactId))
    .where(and(eq(newsletter.id, row.newsletterId), mayGetSql))
    .limit(1);
  if (!found?.html || !found.text) return null;
  const { person } = found;
  // Somebody used an old link after their address came back: it knew only the hash of it.
  if ((await erasedAmong([person.email])).size) {
    await db.transaction((tx) => decline(tx, { contactIds: [person.id] }));
    return null;
  }
  const { unsubscribeUrl, oneClickUrl } = unsubscribeLinks(await unsubscribeLinkFor(person.id, person.email));
  const values = new Map<string, string>([[UNSUBSCRIBE, `${unsubscribeUrl}?m=${row.id}`]]);
  for (const name of CONTACT_VARIABLES) if (person[name]) values.set(name, person[name]);
  for (const [, position] of found.html.matchAll(/\{\{@click_(\d+)\}\}/g)) values.set(clickPlace(Number(position)), clickUrl(row.id, Number(position)));
  return {
    to: person.email,
    name: toDisplayName([person.firstName, person.lastName].filter(Boolean).join(" ")),
    subject: toSubjectLine(fill(found.subject, values, "text").out),
    html: fill(found.html, values, "html").out,
    text: fill(found.text, values, "text").out,
    headers: { "List-Unsubscribe": `<${oneClickUrl}?m=${row.id}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
  };
}

// ---- Results

/** A person needs longer than this after the server took the message; a scanner does not. */
const SCANNER = sql.raw("interval '10 seconds'");

/**
 * The people who clicked, for each link and (position null) in all. Mail services open links by themselves: the moment the
 * message arrives, or every link within seconds. Such openings are left out, and a person's later click on the same link counts.
 */
const clicksOf = (id: string) =>
  db.execute<{ position: number | null; people: number }>(sql`
    with opened as (select k.*, coalesce(m.accepted_at, m.attempted_at) as taken_at, min(k.first_at) over (partition by k.mail_id) as begun
        from ${mailClick} k join ${outgoingMail} m on m.id = k.mail_id where m.newsletter_id = ${id}::uuid),
      judged as (select o.*, count(*) filter (where o.first_at < o.begun + ${SCANNER}) over (partition by o.mail_id) as at_once from opened o),
      links as (select count(*) as n from ${mailLink} where newsletter_id = ${id}::uuid)
    select position, count(distinct mail_id)::int as people from judged, links
      where last_at > taken_at + ${SCANNER} and not (n > 1 and at_once = n and last_at < begun + ${SCANNER})
      group by grouping sets ((position), ())`);

export async function newsletterResults(id: string) {
  const of = (where: ReturnType<typeof sql>) => sql<number>`(count(*) filter (where ${where}))::int`;
  const [[totals], links, { rows: clicks }] = await Promise.all([
    db
      .select({
        people: count(),
        waiting: of(sql`${outgoingMail.status} in ('queued', 'sending')`),
        sent: of(sql`${outgoingMail.status} = 'sent'`),
        skipped: of(sql`${outgoingMail.status} = 'skipped'`),
        failed: of(sql`${outgoingMail.status} = 'failed' and ${outgoingMail.error} <> 'address_refused'`),
        bounced: of(sql`${outgoingMail.bounce} in ('hard', 'refused')`),
        complained: of(sql`${outgoingMail.complainedAt} is not null`),
        unsubscribed: of(sql`${outgoingMail.unsubscribedAt} is not null`),
        // The next portion waits because nobody has read the returns since the last one.
        unheard: sql<boolean>`coalesce(bool_or(${outgoingMail.status} = 'queued' and ${outgoingMail.unproven} and (${brandSender.imapHost} is null or ${brandSender.returnsError} is not null or coalesce(${brandSender.returnsReadAt}, ${brandSender.returnsSince}) < now() - interval '30 minutes')), false)`,
      })
      .from(outgoingMail)
      .leftJoin(brandSender, eq(brandSender.id, outgoingMail.senderId))
      .where(eq(outgoingMail.newsletterId, id)),
    db.select({ position: mailLink.position, url: mailLink.url }).from(mailLink).where(eq(mailLink.newsletterId, id)).orderBy(mailLink.position),
    clicksOf(id),
  ]);
  const clicked = (position: number | null) => clicks.find((row) => row.position === position)?.people ?? 0;
  return { totals: { ...totals, clicked: clicked(null) }, links: links.map((link) => ({ ...link, clicked: clicked(link.position) })) };
}

export const listNewsletters = () =>
  db
    .select({
      id: newsletter.id,
      name: newsletter.name,
      brand: brand.name,
      status: newsletter.status,
      startsAt: newsletter.startsAt,
      updatedAt: newsletter.updatedAt,
      people: sql<number>`(select count(*)::int from ${outgoingMail} o where o.newsletter_id = "newsletter"."id")`,
      sent: sql<number>`(select count(*)::int from ${outgoingMail} o where o.newsletter_id = "newsletter"."id" and o.status = 'sent')`,
    })
    .from(newsletter)
    .innerJoin(brand, eq(brand.id, newsletter.brandId))
    .orderBy(desc(sql`coalesce(${newsletter.startsAt}, ${newsletter.updatedAt})`))
    .limit(200);

/** On its way, or waiting for its time: its brand and sender have to stay. */
export const onItsWay = async (on: Executor, brandId: string) => (await on.select({ id: newsletter.id }).from(newsletter).where(and(eq(newsletter.brandId, brandId), inArray(newsletter.status, ["active", "paused"]))).limit(1)).length > 0;

/** Stops everything the brand sends, or lets it go on: newsletters wait, and so does its transactional mail, a day at most. */
export const stopBrand = (memberId: string, id: string, stop: boolean, allowed: Allowed) =>
  db.transaction(async (tx): Promise<Result> => {
    if (!(await allowed(tx))) return { ok: false, error: "unauthorized" };
    const [row] = await tx.update(brand).set({ stoppedAt: stop ? new Date() : null }).where(and(eq(brand.id, id), stop ? isNull(brand.stoppedAt) : isNotNull(brand.stoppedAt))).returning({ name: brand.name });
    if (!row) return { ok: false, error: "not_found" };
    await tx.insert(accountEvent).values({ type: stop ? "brand_stopped" : "brand_resumed", actorId: memberId, detail: row.name });
    return { ok: true };
  });

/** For the lists a newsletter may go to. */
export const listsOfBrand = (brandId: string) =>
  db
    .select({ id: mailingList.id, name: mailingList.name, people: sql<number>`(select count(*)::int from ${subscription} join ${contact} on "contact"."id" = "subscription"."contact_id" where "subscription"."list_id" = "mailing_list"."id" and ${mayGetSql})` })
    .from(mailingList)
    .where(eq(mailingList.brandId, brandId))
    .orderBy(sql`lower(${mailingList.name})`);
