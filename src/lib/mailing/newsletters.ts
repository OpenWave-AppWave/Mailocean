import { and, count, desc, eq, inArray, isNotNull, isNull, lte, notInArray, or, type SQL, sql, type SQLWrapper } from "drizzle-orm";
import { accountEvent, brand, brandSender, contact, mailingList, mailLink, mailTemplate, newsletter, newsletterImage, newsletterList, outgoingMail, segment, sendingDomain, series, subscription } from "@/db/schema";
import { toDisplayName } from "@/lib/compose-message";
import { atMoment, db, type Executor, type Tx } from "@/lib/db";
import type { DnsCheck } from "@/lib/domain-auth";
import { erasedAmong } from "@/lib/erased-address";
import { unsubscribeLinkFor, unsubscribeLinks } from "@/lib/sending";
import { abPValue } from "@/lib/stats";
import { type Allowed, isForeignKeyViolation, type Result } from "@/lib/team";
import { toSubjectLine } from "@/lib/template";
import { clickUrl, personClicks } from "./clicks";
import { imagesOf } from "./content";
import type { Payload } from "./queue";
import { clickPlace, fill, renderMail, UNSUBSCRIBE } from "./render";
import { inSegment } from "./segments";
import { decline, mayGetSql } from "./subscriptions";
import { CONTACT_VARIABLES, type Content, knownVariables, makeContent, publicImageUrl, publishImages, renderBrand } from "./templates";

const MAX_DRAFTS = 200;
export type NewsletterInput = Content & { name: string; listIds: string[]; segmentId: string | null; test: { subject: string; share: number; hours: number } | null };
type Refusal = { ok: false; error: string; name?: string };

/**
 * Whether `subscription` counts for the newsletter `n`: it is on one of its lists, or on any of the brand's for a series that
 * an event starts. Asked by the trigger, because "no list" must never come to mean "all lists".
 */
const onItsLists = sql`"subscription"."list_id" in (select l.id from ${mailingList} l where l.brand_id = n.brand_id
  and (exists (select 1 from ${newsletterList} nl where nl.newsletter_id = n.id and nl.list_id = l.id) or exists (select 1 from ${series} s where s.id = n.series_id and s.trigger = 'event')))`;

/** The people on the newsletter's lists, in its segment, who may get it now, each once. */
async function audience(id: string, on: Executor) {
  const [row] = await on.select({ rules: segment.rules, brandId: newsletter.brandId }).from(newsletter).leftJoin(segment, eq(segment.id, newsletter.segmentId)).where(eq(newsletter.id, id));
  return sql`from ${subscription} join ${contact} on ${contact.id} = ${subscription.contactId}
    where ${subscription.listId} in (select l.list_id from ${newsletterList} l where l.newsletter_id = ${id}::uuid) and ${mayGetSql} and ${row?.rules ? inSegment(row.brandId, row.rules) : sql`true`}`;
}

// ---- Drafts

/** Starts a draft from one of the brand's templates, or from another newsletter. */
export async function createNewsletter(memberId: string, from: { templateId: string } | { copyOf: string }, name: string, allowed: Allowed): Promise<Result<{ id: string }>> {
  return db.transaction(async (tx): Promise<Result<{ id: string }>> => {
    if (!(await allowed(tx))) return { ok: false, error: "unauthorized" };
    const [source] =
      "templateId" in from
        ? await tx.select({ brandId: mailTemplate.brandId, subject: mailTemplate.subject, preheader: mailTemplate.preheader, doc: mailTemplate.doc }).from(mailTemplate).where(and(eq(mailTemplate.id, from.templateId), eq(mailTemplate.kind, "marketing")))
        : await tx.select({ brandId: newsletter.brandId, subject: newsletter.subject, preheader: newsletter.preheader, doc: newsletter.doc, segmentId: newsletter.segmentId, subjectB: newsletter.subjectB, testShare: newsletter.testShare, testHours: newsletter.testHours }).from(newsletter).where(eq(newsletter.id, from.copyOf));
    if (!source) return { ok: false, error: "not_found" };
    if ((await tx.$count(newsletter, and(eq(newsletter.brandId, source.brandId), eq(newsletter.status, "draft"), isNull(newsletter.seriesId)))) >= MAX_DRAFTS) return { ok: false, error: "too_many_newsletters" };
    const [row] = await tx.insert(newsletter).values({ ...source, name, createdById: memberId }).returning({ id: newsletter.id });
    const images = imagesOf(source.doc);
    if (images.length) await tx.insert(newsletterImage).values(images.map((mediaId) => ({ newsletterId: row.id, mediaId })));
    // With one list there is nothing to choose.
    const lists = await tx.select({ id: mailingList.id }).from(mailingList).where(eq(mailingList.brandId, source.brandId)).limit(2);
    if (lists.length === 1) await tx.insert(newsletterList).values({ newsletterId: row.id, listId: lists[0].id });
    return { ok: true, id: row.id };
  });
}

/** The newsletter as a draft (a message of a series also while that is paused), held to the end. Its brand first, as everywhere: its look may change at the same moment. The weaker lock lets the brand's transactional mail in. */
async function holdDraft(tx: Tx, id: string) {
  const [found] = await tx.select({ brandId: newsletter.brandId }).from(newsletter).where(eq(newsletter.id, id));
  if (!found) return null;
  await tx.select({ id: brand.id }).from(brand).where(eq(brand.id, found.brandId)).for("no key update");
  const [row] = await tx.select().from(newsletter).where(and(eq(newsletter.id, id), or(eq(newsletter.status, "draft"), and(eq(newsletter.status, "paused"), isNotNull(newsletter.seriesId))))).for("update");
  return row ?? null;
}

/** The message made, with both subjects checked for variables. */
function checked(of: Parameters<typeof makeContent>[0], content: Content, subjectB: string | null | undefined) {
  const known = knownVariables("marketing", []);
  const second = subjectB ? makeContent(of, "marketing", { ...content, subject: subjectB }, known) : null;
  return second && !second.ok ? second : makeContent(of, "marketing", content, known);
}

export const saveNewsletter = (id: string, input: NewsletterInput, allowed: Allowed) =>
  db.transaction(async (tx): Promise<{ ok: true } | Refusal> => {
    if (!(await allowed(tx))) return { ok: false, error: "unauthorized" };
    const row = await holdDraft(tx, id);
    const of = row && (await renderBrand(row.brandId, tx));
    if (!of) return { ok: false, error: "newsletter_not_draft" };
    const made = checked(of, input, input.test?.subject);
    if (!made.ok) return made;
    // Who gets a message of a series is the series' business.
    if (row.seriesId) input = { ...input, listIds: [], segmentId: null, test: null };
    if (input.segmentId && !(await tx.$count(segment, and(eq(segment.id, input.segmentId), eq(segment.brandId, row.brandId))))) return { ok: false, error: "segment_missing" };
    if (!(await publishImages(tx, of, made.doc))) return { ok: false, error: "image_missing" };
    const lists = input.listIds.length ? await tx.select({ id: mailingList.id }).from(mailingList).where(and(inArray(mailingList.id, input.listIds), eq(mailingList.brandId, row.brandId))) : [];
    await tx.update(newsletter).set({ name: input.name, subject: input.subject, preheader: input.preheader, doc: made.doc, segmentId: input.segmentId, subjectB: input.test?.subject ?? null, testShare: input.test?.share ?? null, testHours: input.test?.hours ?? null, updatedAt: new Date() }).where(eq(newsletter.id, id));
    if (!row.seriesId) await tx.delete(newsletterList).where(eq(newsletterList.newsletterId, id));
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
    const [row] = await tx.delete(newsletter).where(and(eq(newsletter.id, id), eq(newsletter.status, "draft"), isNull(newsletter.seriesId))).returning({ id: newsletter.id });
    return row ? { ok: true } : { ok: false, error: "newsletter_not_draft" };
  });

export async function getNewsletter(id: string) {
  const [row] = await db.select().from(newsletter).where(eq(newsletter.id, id));
  if (!row) return null;
  const lists = await db.select({ id: newsletterList.listId }).from(newsletterList).where(eq(newsletterList.newsletterId, id));
  return { ...row, listIds: lists.map((l) => l.id) };
}

// ---- What is missing before it can start

/** What keeps a brand from sending newsletters and series, and the sender they go out from. */
export async function brandReadiness(brandId: string, on: Tx | typeof db = db) {
  const [row] = await on
    .select({ stoppedAt: brand.stoppedAt, company: brand.company, address: brand.address, sender: brandSender.fromEmail, senderId: brandSender.id, status: brandSender.status, autoPause: brandSender.autoPause, imapHost: brandSender.imapHost, returnsError: brandSender.returnsError, perMinute: brandSender.perMinute, dailyLimit: brandSender.dailyLimit, dns: sendingDomain.dnsCheck })
    .from(brand)
    .leftJoin(brandSender, and(eq(brandSender.brandId, brand.id), eq(brandSender.stream, "marketing")))
    .leftJoin(sendingDomain, eq(sendingDomain.id, brandSender.domainId))
    .where(eq(brand.id, brandId));
  if (!row) return null;
  const dns = row.dns as DnsCheck | null;
  const missing = [
    !row.senderId ? "sender" : (row.status !== "ok" || row.autoPause) && "senderStopped",
    // Without it nobody hears that a list is bad.
    row.senderId && (!row.imapHost || row.returnsError) && "returns",
    row.senderId && !(dns?.spf.status === "ok" && dns.dkim.status === "ok" && dns.dmarc.status === "ok") && "dns",
    !(row.company && row.address) && "footer",
    row.stoppedAt && "brandStopped",
  ].filter((what) => typeof what === "string");
  return { missing, senderId: row.senderId, sender: row.sender, perMinute: row.perMinute ?? 1, dailyLimit: row.dailyLimit ?? 1 };
}

/** Everything that stops a start, and what the member confirms: how many people, from which address. */
export async function newsletterReadiness(id: string, on: Tx | typeof db = db) {
  const [row] = await on.select({ brandId: newsletter.brandId, savedAt: newsletter.updatedAt }).from(newsletter).where(eq(newsletter.id, id));
  const ready = row && (await brandReadiness(row.brandId, on));
  if (!ready) return null;
  const lists = await on.$count(newsletterList, eq(newsletterList.newsletterId, id));
  const { rows } = await on.execute<{ people: number }>(sql`select count(distinct ${contact.id})::int as people ${await audience(id, on)}`);
  const recipients = rows[0].people;
  const nobody = !lists ? "lists" : recipients ? null : "people";
  return { ...ready, missing: [...(nobody ? [nobody] : []), ...ready.missing], recipients, savedAt: row.savedAt };
}

// ---- Start and stop

/** What goes out: the HTML with links that lead through us, so that clicks can be counted, and the text. */
export async function makeReady(tx: Tx, of: NonNullable<Awaited<ReturnType<typeof renderBrand>>>, row: typeof newsletter.$inferSelect): Promise<Result<{ html: string; text: string }>> {
  const made = checked(of, row, row.subjectB);
  if (!made.ok) return { ok: false, error: made.error };
  if (!(await publishImages(tx, of, made.doc))) return { ok: false, error: "image_missing" };
  // A message of a series may be changed and made again: links in mail already sent keep their places.
  const urls = (await tx.select({ url: mailLink.url }).from(mailLink).where(eq(mailLink.newsletterId, row.id)).orderBy(mailLink.position)).map((link) => link.url);
  const known = urls.length;
  const track = (href: string) => {
    // As a header takes it: with letters outside ASCII encoded.
    const url = new URL(href).href;
    return urls.includes(url) ? urls.indexOf(url) : urls.push(url) - 1;
  };
  const { html } = renderMail({ doc: made.doc, subject: row.subjectB ? of.name : row.subject, preheader: row.preheader, brand: of, stream: "marketing", imageUrl: publicImageUrl, track });
  if (urls.length > known) await tx.insert(mailLink).values(urls.slice(known).map((url, i) => ({ newsletterId: row.id, position: known + i, url })));
  return { ok: true, html, text: made.text };
}

/** Nobody confirmed the address, and no message of the brand ever arrived there. `p`: the person, with `confirmed`. */
export const unprovenSql = (brandId: SQLWrapper) => sql`not p.confirmed and not exists (select 1 from ${outgoingMail} o where o.brand_id = ${brandId} and (o.contact_id = p.id or o.to_email = p.email) and o.status = 'sent' and o.bounce is null and o.attempted_at < now() - interval '1 day')`;

class Changed extends Error {}

/**
 * Which subject a person tests, or null for those who wait. The order comes from a hash of both ids, so every newsletter
 * splits people in another way, and the two halves never differ by more than one.
 */
const split = (id: string, share: number) => {
  const place = sql`row_number() over (order by sha256(convert_to(${id} || p.id::text, 'UTF8')))`;
  return sql`case when ${place} > greatest(2, ceil(count(*) over () * ${share}::int / 100.0)) then null when ${place} % 2 = 1 then 'a' else 'b' end`;
};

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
      if (!of || row.seriesId) return { ok: false, error: "newsletter_not_draft" };
      if (row.updatedAt.getTime() !== savedAt.getTime()) return { ok: false, error: "newsletter_changed" };
      const readiness = await newsletterReadiness(id, tx);
      if (!readiness || readiness.missing.length) return { ok: false, error: "newsletter_not_ready" };
      const made = await makeReady(tx, of, row);
      if (!made.ok) return made;
      const { html, text } = made;
      const startsAt = at ?? new Date();
      await tx.update(newsletter).set({ status: "active", html, text, startsAt, startedById: memberId, updatedAt: new Date() }).where(eq(newsletter.id, id));
      const { rowCount } = await tx.execute(sql`insert into ${outgoingMail} (id, brand_id, sender_id, kind, newsletter_id, contact_id, next_attempt_at, variant, unproven)
        select gen_random_uuid(), ${row.brandId}::uuid, ${readiness.senderId}::uuid, 'newsletter', ${id}::uuid, p.id, ${sql.param(startsAt, outgoingMail.nextAttemptAt)},
          ${row.subjectB ? split(id, row.testShare ?? 100) : sql`null`},
          ${unprovenSql(sql`${row.brandId}::uuid`)}
        from (select ${contact.id} as id, ${contact.email} as email, bool_or(${subscription.confirmedAt} is not null) as confirmed ${await audience(id, tx)} group by 1, 2) p order by p.id`);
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

/** Holds back what has not left yet. A message handed over at this moment still goes. Pausing again counts as the newest pause. */
export const pauseNewsletter = (id: string, allowed: Allowed) => setPaused(id, new Date(), inArray(newsletter.status, ["active", "paused"]), "newsletter_not_active", allowed);

/** Lets it go on, only from the pause the member saw. */
export const resumeNewsletter = (id: string, seen: Date | null, allowed: Allowed) => setPaused(id, null, and(eq(newsletter.status, "paused"), atMoment(newsletter.pausedAt, seen)), "changed_meanwhile", allowed);

const setPaused = (id: string, pausedAt: Date | null, from: SQL | undefined, refusal: string, allowed: Allowed) =>
  db.transaction(async (tx): Promise<Result> => {
    if (!(await allowed(tx))) return { ok: false, error: "unauthorized" };
    const [row] = await tx.update(newsletter).set({ status: pausedAt ? "paused" : "active", pausedAt, updatedAt: new Date() }).where(and(eq(newsletter.id, id), isNull(newsletter.seriesId), from)).returning({ id: newsletter.id });
    return row ? { ok: true } : { ok: false, error: refusal };
  });

/** For good. One of which nothing left yet becomes a draft again. */
export const stopNewsletter = (memberId: string, id: string, allowed: Allowed) =>
  db.transaction(async (tx): Promise<Result> => {
    if (!(await allowed(tx))) return { ok: false, error: "unauthorized" };
    const [row] = await tx.select({ name: newsletter.name, brand: brand.name }).from(newsletter).innerJoin(brand, eq(brand.id, newsletter.brandId)).where(and(eq(newsletter.id, id), isNull(newsletter.seriesId), inArray(newsletter.status, ["active", "paused"]))).for("update", { of: newsletter });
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
      await tx.update(newsletter).set({ status: "draft", startsAt: null, html: null, text: null, winner: null, startedById: null, updatedAt: new Date() }).where(eq(newsletter.id, id));
    }
    await tx.insert(accountEvent).values({ type: "newsletter_stopped", actorId: memberId, detail: `${row.brand}: ${row.name}` });
    return { ok: true };
  });

/** The test is over: chooses the subject more people clicked, the first one when both did equally well. */
export async function chooseWinners() {
  const due = await db
    .select({ id: newsletter.id })
    .from(newsletter)
    .where(and(eq(newsletter.status, "active"), isNotNull(newsletter.subjectB), isNull(newsletter.winner), sql`not exists (select 1 from ${outgoingMail} o where o.newsletter_id = "newsletter"."id" and o.variant is not null and (o.status in ('queued', 'sending') or coalesce(o.accepted_at, o.attempted_at) > now() - make_interval(hours => "newsletter"."test_hours")))`));
  for (const { id } of due) {
    const { test } = await newsletterResults(id);
    const rate = ({ sent, clicked }: { sent: number; clicked: number }) => (sent ? clicked / sent : 0);
    // Once: another runner that comes to it at the same moment finds it chosen.
    await db.update(newsletter).set({ winner: test && rate(test.b) > rate(test.a) ? "b" : "a" }).where(and(eq(newsletter.id, id), eq(newsletter.status, "active"), isNull(newsletter.winner)));
  }
}

/** Nothing of these waits any more. What came back from its server after a stop goes nowhere. */
export async function finishNewsletters() {
  await db.update(outgoingMail).set({ status: "skipped" }).where(and(eq(outgoingMail.status, "queued"), sql`${outgoingMail.newsletterId} in (select n.id from ${newsletter} n where n.status = 'stopped')`));
  await db
    .update(newsletter)
    .set({ status: "sent", finishedAt: new Date() })
    .where(and(eq(newsletter.status, "active"), isNull(newsletter.seriesId), lte(newsletter.startsAt, new Date()), sql`not exists (select 1 from ${outgoingMail} o where o.newsletter_id = "newsletter"."id" and o.status in ('queued', 'sending'))`));
}

// ---- One person's message

/** Asked in the very write that hands the message over: a "no", a pause or a stop until then still counts. */
export const stillWanted = sql`exists (select 1 from ${newsletter} n join ${contact} on "contact"."id" = "outgoing_mail"."contact_id" join ${subscription} on "subscription"."contact_id" = "contact"."id"
  where n.id = "outgoing_mail"."newsletter_id" and n.status = 'active' and ${onItsLists} and ${mayGetSql})`;

/**
 * The message for the person of a queue row, made the moment it leaves; null when they may not get it any more: they
 * unsubscribed, were blocked, erased or deleted since the start, or their list is gone.
 */
export async function newsletterMessage(row: { id: string; newsletterId: string | null; contactId: string | null; variant: "a" | "b" | null }): Promise<Payload | null> {
  if (!row.newsletterId || !row.contactId) return null;
  const [found] = await db
    .select({ person: contact, subject: newsletter.subject, subjectB: newsletter.subjectB, winner: newsletter.winner, html: newsletter.html, text: newsletter.text })
    .from(newsletter)
    .innerJoin(subscription, eq(subscription.contactId, row.contactId))
    .innerJoin(contact, eq(contact.id, subscription.contactId))
    .where(and(eq(newsletter.id, row.newsletterId), sql`exists (select 1 from ${newsletter} n where n.id = "newsletter"."id" and ${onItsLists})`, mayGetSql))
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
    subject: toSubjectLine(fill(((row.variant ?? found.winner) === "b" && found.subjectB) || found.subject, values, "text").out),
    html: fill(found.html, values, "html").out,
    text: fill(found.text, values, "text").out,
    headers: { "List-Unsubscribe": `<${oneClickUrl}?m=${row.id}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
  };
}

// ---- Results

/** The people who clicked, for each link and for each subject tested (null: everybody else), and in all. */
const clicksOf = (id: string) =>
  db.execute<{ position: number | null; variant: "a" | "b" | null; by: number; people: number }>(sql`
    select position, variant, grouping(position, variant) as by, count(distinct mail_id)::int as people
      from ${personClicks(sql`m.newsletter_id = ${id}::uuid`)} group by grouping sets ((position), (variant), ())`);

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
        sentA: of(sql`${outgoingMail.status} = 'sent' and ${outgoingMail.variant} = 'a'`),
        sentB: of(sql`${outgoingMail.status} = 'sent' and ${outgoingMail.variant} = 'b'`),
        // The next portion waits because nobody has read the returns since the last one.
        unheard: sql<boolean>`coalesce(bool_or(${outgoingMail.status} = 'queued' and ${outgoingMail.unproven} and (${brandSender.imapHost} is null or ${brandSender.returnsError} is not null or coalesce(${brandSender.returnsReadAt}, ${brandSender.returnsSince}) < now() - interval '30 minutes')), false)`,
      })
      .from(outgoingMail)
      .leftJoin(brandSender, eq(brandSender.id, outgoingMail.senderId))
      .where(eq(outgoingMail.newsletterId, id)),
    db.select({ position: mailLink.position, url: mailLink.url }).from(mailLink).where(eq(mailLink.newsletterId, id)).orderBy(mailLink.position),
    clicksOf(id),
  ]);
  // `grouping`: the bits say what a row does not tell apart.
  const clicked = (by: number, match: Partial<(typeof clicks)[number]> = {}) => clicks.find((row) => Number(row.by) === by && Object.entries(match).every(([key, value]) => row[key as keyof typeof row] === value))?.people ?? 0;
  const { sentA, sentB, ...rest } = totals;
  const [a, b] = [{ sent: sentA, clicked: clicked(2, { variant: "a" }) }, { sent: sentB, clicked: clicked(2, { variant: "b" }) }];
  const p = abPValue({ sent: a.sent, replied: a.clicked }, { sent: b.sent, replied: b.clicked });
  return {
    totals: { ...rest, clicked: clicked(3) },
    links: links.map((link) => ({ ...link, clicked: clicked(1, { position: link.position }) })),
    // `sure`: so large a difference is seldom chance.
    test: a.sent + b.sent ? { a, b, sure: p !== null && p < 0.05 && Math.min(a.sent, b.sent) >= 30 } : null,
  };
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
    .where(isNull(newsletter.seriesId))
    .orderBy(desc(sql`coalesce(${newsletter.startsAt}, ${newsletter.updatedAt})`))
    .limit(200);

/** On its way, or waiting for its time: its brand and sender have to stay. A series only while it is on. */
export const onItsWay = async (on: Executor, brandId: string) => (await on.select({ id: newsletter.id }).from(newsletter).where(and(eq(newsletter.brandId, brandId), or(eq(newsletter.status, "active"), and(eq(newsletter.status, "paused"), isNull(newsletter.seriesId))))).limit(1)).length > 0;

/** Stops everything the brand sends: newsletters wait, and so does its transactional mail, a day at most. */
export const stopBrand = (memberId: string, id: string, allowed: Allowed) =>
  db.transaction(async (tx): Promise<Result> => {
    if (!(await allowed(tx))) return { ok: false, error: "unauthorized" };
    const [was] = await tx.select({ name: brand.name, stoppedAt: brand.stoppedAt }).from(brand).where(eq(brand.id, id)).for("no key update");
    if (!was) return { ok: false, error: "not_found" };
    // Pressed again: the newest "stop" counts.
    await tx.update(brand).set({ stoppedAt: new Date() }).where(eq(brand.id, id));
    if (!was.stoppedAt) await tx.insert(accountEvent).values({ type: "brand_stopped", actorId: memberId, detail: was.name });
    return { ok: true };
  });

/** Only from the stop the member saw. */
export const resumeBrand = (memberId: string, id: string, seen: Date, allowed: Allowed) =>
  db.transaction(async (tx): Promise<Result> => {
    if (!(await allowed(tx))) return { ok: false, error: "unauthorized" };
    const [row] = await tx.update(brand).set({ stoppedAt: null }).where(and(eq(brand.id, id), eq(brand.stoppedAt, seen))).returning({ name: brand.name });
    if (!row) return { ok: false, error: "changed_meanwhile" };
    await tx.insert(accountEvent).values({ type: "brand_resumed", actorId: memberId, detail: row.name });
    return { ok: true };
  });

/** For the lists a newsletter may go to. */
export const listsOfBrand = (brandId: string) =>
  db
    .select({ id: mailingList.id, name: mailingList.name, people: sql<number>`(select count(*)::int from ${subscription} join ${contact} on "contact"."id" = "subscription"."contact_id" where "subscription"."list_id" = "mailing_list"."id" and ${mayGetSql})` })
    .from(mailingList)
    .where(eq(mailingList.brandId, brandId))
    .orderBy(sql`lower(${mailingList.name})`);
