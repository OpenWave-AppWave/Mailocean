import { and, asc, count, eq, isNull, sql } from "drizzle-orm";
import { accountEvent, brand, brandSender, contact, mailingList, mailTemplate, newsletter, newsletterImage, newsletterList, outgoingMail, series, seriesRun, subscription } from "@/db/schema";
import { db, type Tx } from "@/lib/db";
import type { Allowed, Result } from "@/lib/team";
import { imagesOf } from "./content";
import { brandReadiness, makeReady, unprovenSql } from "./newsletters";
import { mayGetSql } from "./subscriptions";
import { renderBrand } from "./templates";

// A series is a row of newsletters with a place and a delay each. A person's messages go into the brand's queue one by one,
// so everything that holds for a newsletter (the checks before each message, limits, portions, clicks) holds here too.

export const MAX_MESSAGES = 10;
export const EVENT_NAME = /^[a-z0-9][a-z0-9-]{0,59}$/;
const MAX_SERIES = 50;
/** From the second message on: ten at once would be a flood in somebody's inbox. */
const MIN_DELAY = 60;
/** People moved on in one go; the next minute takes the next. */
const AT_ONCE = 1000;

export type Trigger = { trigger: "subscribed"; listId: string } | { trigger: "event"; event: string };
const columnsOf = (on: Trigger) => ({ trigger: on.trigger, listId: on.trigger === "subscribed" ? on.listId : null, event: on.trigger === "event" ? on.event : null });

// ---- In the panel

export const listSeries = () =>
  db
    .select({ id: series.id, name: series.name, brand: brand.name, trigger: series.trigger, list: mailingList.name, event: series.event, status: series.status, messages: sql<number>`(select count(*)::int from ${newsletter} n where n.series_id = "series"."id")`, people: sql<number>`(select count(*)::int from ${seriesRun} r where r.series_id = "series"."id" and r.status = 'active')` })
    .from(series)
    .innerJoin(brand, eq(brand.id, series.brandId))
    .leftJoin(mailingList, eq(mailingList.id, series.listId))
    .orderBy(asc(sql`lower(${brand.name})`), asc(sql`lower(${series.name})`));

const messagesOf = (on: Tx | typeof db, id: string) => on.select().from(newsletter).where(eq(newsletter.seriesId, id)).orderBy(asc(newsletter.position));

export async function getSeries(id: string) {
  const [row] = await db.select().from(series).where(eq(series.id, id));
  if (!row) return null;
  const [messages, runs, { rows }] = await Promise.all([
    messagesOf(db, id),
    db.select({ status: seriesRun.status, people: count() }).from(seriesRun).where(eq(seriesRun.seriesId, id)).groupBy(seriesRun.status),
    // Whoever a pause holds up: their next message is due, or in the queue already.
    db.execute<{ people: number; since: string | null }>(sql`select count(*)::int as people, to_char(min(coalesce(r.next_at, o.created_at)), 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as since from ${seriesRun} r
      left join lateral (select o.created_at from ${outgoingMail} o join ${newsletter} n on n.id = o.newsletter_id where n.series_id = r.series_id and o.contact_id = r.contact_id and o.status = 'queued' limit 1) o on true
      where r.series_id = ${id}::uuid and r.status = 'active' and (r.next_at <= now() or o.created_at is not null)`),
  ]);
  const people = (status: (typeof runs)[number]["status"]) => runs.find((run) => run.status === status)?.people ?? 0;
  return { ...row, messages, people: { active: people("active"), finished: people("finished"), stopped: people("stopped") }, due: { people: rows[0].people, since: rows[0].since ? new Date(rows[0].since) : null } };
}

/** The series, held to the end; its brand first, as everywhere. */
async function hold(tx: Tx, id: string) {
  const [found] = await tx.select({ brandId: series.brandId }).from(series).where(eq(series.id, id));
  if (!found) return null;
  await tx.select({ id: brand.id }).from(brand).where(eq(brand.id, found.brandId)).for("no key update");
  const [row] = await tx.select().from(series).where(eq(series.id, id)).for("update");
  return row ?? null;
}
const listOfBrand = async (tx: Tx, brandId: string, on: Trigger) => on.trigger === "event" || (await tx.$count(mailingList, and(eq(mailingList.id, on.listId), eq(mailingList.brandId, brandId)))) > 0;

export const createSeries = (memberId: string, brandId: string, name: string, on: Trigger, allowed: Allowed) =>
  db.transaction(async (tx): Promise<Result<{ id: string }>> => {
    if (!(await allowed(tx))) return { ok: false, error: "unauthorized" };
    const [owner] = await tx.select({ id: brand.id }).from(brand).where(eq(brand.id, brandId)).for("no key update");
    if (!owner || !(await listOfBrand(tx, brandId, on))) return { ok: false, error: "not_found" };
    if ((await tx.$count(series, eq(series.brandId, brandId))) >= MAX_SERIES) return { ok: false, error: "too_many_series" };
    const [row] = await tx.insert(series).values({ brandId, name, ...columnsOf(on), createdById: memberId }).returning({ id: series.id });
    return { ok: true, id: row.id };
  });

/** Its name at any time; what starts it only until it was turned on, because people are on their way from then on. */
export const saveSeries = (id: string, name: string, on: Trigger, allowed: Allowed) =>
  db.transaction(async (tx): Promise<Result> => {
    if (!(await allowed(tx))) return { ok: false, error: "unauthorized" };
    const row = await hold(tx, id);
    if (!row || !(await listOfBrand(tx, row.brandId, on))) return { ok: false, error: "not_found" };
    await tx.update(series).set({ name, ...(!row.activatedAt && columnsOf(on)), updatedAt: new Date() }).where(eq(series.id, id));
    return { ok: true };
  });

/** Only one that never was on: later it is the record of what was sent. */
export const deleteSeries = (id: string, allowed: Allowed) =>
  db.transaction(async (tx): Promise<Result> => {
    if (!(await allowed(tx))) return { ok: false, error: "unauthorized" };
    const [row] = await tx.delete(series).where(and(eq(series.id, id), isNull(series.activatedAt))).returning({ id: series.id });
    return row ? { ok: true } : { ok: false, error: "series_was_on" };
  });

/** Adds a message at the end, from one of the brand's templates. `after`: how many the member saw, so that a second press adds nothing. */
export const addMessage = (memberId: string, id: string, templateId: string, delayMinutes: number, after: number, allowed: Allowed) =>
  db.transaction(async (tx): Promise<Result<{ id: string }>> => {
    if (!(await allowed(tx))) return { ok: false, error: "unauthorized" };
    const row = await hold(tx, id);
    if (!row || row.status === "active") return { ok: false, error: "series_is_on" };
    const [template] = await tx.select({ name: mailTemplate.name, subject: mailTemplate.subject, preheader: mailTemplate.preheader, doc: mailTemplate.doc }).from(mailTemplate).where(and(eq(mailTemplate.id, templateId), eq(mailTemplate.brandId, row.brandId), eq(mailTemplate.kind, "marketing")));
    if (!template) return { ok: false, error: "not_found" };
    const position = await tx.$count(newsletter, eq(newsletter.seriesId, id));
    if (position !== after) return { ok: false, error: "changed_meanwhile" };
    if (position >= MAX_MESSAGES) return { ok: false, error: "too_many_messages" };
    if (position && delayMinutes < MIN_DELAY) return { ok: false, error: "series_delay_short" };
    const [made] = await tx.insert(newsletter).values({ ...template, brandId: row.brandId, seriesId: id, position, delayMinutes, createdById: memberId }).returning({ id: newsletter.id });
    const images = imagesOf(template.doc);
    if (images.length) await tx.insert(newsletterImage).values(images.map((mediaId) => ({ newsletterId: made.id, mediaId })));
    return { ok: true, id: made.id };
  });

export const setDelay = (id: string, messageId: string, delayMinutes: number, allowed: Allowed) =>
  db.transaction(async (tx): Promise<Result> => {
    if (!(await allowed(tx))) return { ok: false, error: "unauthorized" };
    const row = await hold(tx, id);
    if (!row || row.status === "active") return { ok: false, error: "series_is_on" };
    const mine = and(eq(newsletter.id, messageId), eq(newsletter.seriesId, id));
    const [old] = await tx.select({ position: newsletter.position, delayMinutes: newsletter.delayMinutes }).from(newsletter).where(mine);
    if (!old) return { ok: false, error: "not_found" };
    if (old.position && delayMinutes < MIN_DELAY) return { ok: false, error: "series_delay_short" };
    await tx.update(newsletter).set({ delayMinutes, updatedAt: new Date() }).where(mine);
    // Whoever waits for this very message waits as long as it says now.
    await tx
      .update(seriesRun)
      .set({ nextAt: sql`${seriesRun.nextAt} + make_interval(mins => ${delayMinutes - (old.delayMinutes ?? 0)}::int)` })
      .where(and(eq(seriesRun.seriesId, id), eq(seriesRun.status, "active"), eq(seriesRun.nextPosition, old.position ?? 0)));
    return { ok: true };
  });

/** Until the series was on: later people stand between its messages. */
export const removeMessage = (id: string, messageId: string, allowed: Allowed) =>
  db.transaction(async (tx): Promise<Result> => {
    if (!(await allowed(tx))) return { ok: false, error: "unauthorized" };
    const row = await hold(tx, id);
    if (!row || row.activatedAt) return { ok: false, error: "series_was_on" };
    const [gone] = await tx.delete(newsletter).where(and(eq(newsletter.id, messageId), eq(newsletter.seriesId, id))).returning({ position: newsletter.position });
    if (!gone) return { ok: false, error: "not_found" };
    await tx.update(newsletter).set({ position: sql`${newsletter.position} - 1` }).where(and(eq(newsletter.seriesId, id), sql`${newsletter.position} > ${gone.position}`));
    await tx.update(series).set({ updatedAt: new Date() }).where(eq(series.id, id));
    return { ok: true };
  });

/**
 * Turns it on: from now on whoever joins the list, or the event names, gets it; nobody who joined before. `savedAt`: the
 * newest change the member saw.
 */
export const startSeries = (memberId: string, id: string, savedAt: Date, allowed: Allowed) =>
  db.transaction(async (tx): Promise<Result> => {
    if (!(await allowed(tx))) return { ok: false, error: "unauthorized" };
    const row = await hold(tx, id);
    const of = row && (await renderBrand(row.brandId, tx));
    if (!of || row.status === "active") return { ok: false, error: "series_is_on" };
    const messages = await tx.select().from(newsletter).where(eq(newsletter.seriesId, id)).orderBy(asc(newsletter.position)).for("update");
    if (newestChange(row, messages).getTime() !== savedAt.getTime()) return { ok: false, error: "newsletter_changed" };
    const ready = await brandReadiness(row.brandId, tx);
    if (!messages.length || ready?.missing.length !== 0) return { ok: false, error: "newsletter_not_ready" };
    // All of them first: one that cannot be made must leave none switched on.
    const all: { message: (typeof messages)[number]; html: string; text: string }[] = [];
    for (const message of messages) {
      const made = await makeReady(tx, of, message);
      if (!made.ok) return made;
      all.push({ message, html: made.html, text: made.text });
    }
    for (const { message, ...made } of all) {
      // The brand may have another sender since the pause.
      await tx.update(outgoingMail).set({ senderId: ready.senderId }).where(and(eq(outgoingMail.newsletterId, message.id), eq(outgoingMail.status, "queued")));
      await tx.update(newsletter).set({ status: "active", html: made.html, text: made.text, startsAt: sql`coalesce(${newsletter.startsAt}, now())`, startedById: memberId }).where(eq(newsletter.id, message.id));
      if (row.listId) await tx.insert(newsletterList).values({ newsletterId: message.id, listId: row.listId }).onConflictDoNothing();
    }
    await tx.update(series).set({ status: "active", activatedAt: sql`coalesce(${series.activatedAt}, now())` }).where(eq(series.id, id));
    await tx.insert(accountEvent).values({ type: "series_started", actorId: memberId, detail: `${of.name}: ${row.name}` });
    return { ok: true };
  });
export const newestChange = (row: { updatedAt: Date }, messages: { updatedAt: Date }[]) => new Date(Math.max(row.updatedAt.getTime(), ...messages.map((message) => message.updatedAt.getTime())));

/** Nobody new starts, and nothing goes out until it is on again. */
export const pauseSeries = (memberId: string, id: string, allowed: Allowed) =>
  db.transaction(async (tx): Promise<Result> => {
    if (!(await allowed(tx))) return { ok: false, error: "unauthorized" };
    const row = await hold(tx, id);
    // Stopped by somebody else a moment ago: that is what was wanted.
    if (row?.status === "paused") return { ok: true };
    if (row?.status !== "active") return { ok: false, error: "series_is_off" };
    await tx.update(series).set({ status: "paused" }).where(eq(series.id, id));
    await tx.update(newsletter).set({ status: "paused" }).where(eq(newsletter.seriesId, id));
    await tx.insert(accountEvent).values({ type: "series_paused", actorId: memberId, detail: row.name });
    return { ok: true };
  });

// ---- People

/**
 * Starts the series that wait for this, once per person. Only for what people did themselves (their confirmed sign-up, a
 * site's sign-up or event): a file of a thousand people would be a sending nobody confirmed.
 */
export async function startRuns(tx: Tx, contactId: string, on: { listId: string } | { brandId: string; event: string }) {
  const which = "listId" in on ? sql`s.trigger = 'subscribed' and s.list_id = ${on.listId}::uuid` : sql`s.trigger = 'event' and s.brand_id = ${on.brandId}::uuid and s.event = ${on.event}`;
  await tx.execute(sql`insert into ${seriesRun} (series_id, contact_id, next_at) select s.id, ${contactId}::uuid, now() + make_interval(mins => n.delay_minutes) from ${series} s join ${newsletter} n on n.series_id = s.id and n.position = 0 where s.status = 'active' and ${which} on conflict do nothing`);
}

/** A site says that something happened to somebody. Only an active subscriber of the brand is meant; the site never learns whether. */
export async function reportEvent(tx: Tx, brandId: string, event: string, email: string) {
  const [who] = await tx
    .select({ id: contact.id })
    .from(contact)
    .innerJoin(subscription, eq(subscription.contactId, contact.id))
    .innerJoin(mailingList, and(eq(mailingList.id, subscription.listId), eq(mailingList.brandId, brandId)))
    .where(and(eq(contact.email, email), mayGetSql))
    .limit(1);
  if (who) await startRuns(tx, who.id, { brandId, event });
}

/** Whether the person of run `r` in series `s` still gets its mail. */
const stillIn = sql`exists (select 1 from ${contact} join ${subscription} on "subscription"."contact_id" = "contact"."id" join ${mailingList} l on l.id = "subscription"."list_id"
  where "contact"."id" = r.contact_id and l.brand_id = s.brand_id and (s.trigger = 'event' or l.id = s.list_id) and ${mayGetSql})`;

/** Every minute: whoever left goes no further, a message that went out starts the time to the next, and due ones are queued. */
export async function advanceSeries() {
  await db.execute(sql`update ${seriesRun} r set status = 'stopped', next_at = null from ${series} s where s.id = r.series_id and r.status = 'active' and not ${stillIn}`);
  // Also what was already waiting: they may sign up anew before it leaves.
  await db.execute(sql`update ${outgoingMail} o set status = 'skipped' from ${newsletter} n join ${seriesRun} r on r.series_id = n.series_id where o.newsletter_id = n.id and o.contact_id = r.contact_id and o.status = 'queued' and r.status = 'stopped'`);
  // The delay counts from the message itself, so that a sender that stood still does not send two at once.
  await db.execute(sql`update ${seriesRun} r set
      status = case when o.status = 'skipped' or o.bounce = 'hard' then 'stopped' when f.id is null then 'finished' else 'active' end,
      next_at = case when o.status = 'skipped' or o.bounce = 'hard' then null else coalesce(o.accepted_at, o.attempted_at, now()) + make_interval(mins => f.delay_minutes) end
    from ${newsletter} n join ${outgoingMail} o on o.newsletter_id = n.id left join ${newsletter} f on f.series_id = n.series_id and f.position = n.position + 1
    where r.status = 'active' and r.next_at is null and n.series_id = r.series_id and n.position = r.next_position - 1 and o.contact_id = r.contact_id and o.status not in ('queued', 'sending')`);
  // Ahead of a newsletter that is going out: somebody who just signed up waits for this one. A contact that is being deleted
  // at this moment is left alone, or the two would wait for each other.
  await db.execute(sql`with due as (select r.series_id, r.contact_id, r.next_position from ${seriesRun} r join ${series} s on s.id = r.series_id join ${contact} c on c.id = r.contact_id where r.status = 'active' and r.next_at <= now() and s.status = 'active' order by r.next_at limit ${AT_ONCE}
        for update of r skip locked for key share of c skip locked),
      queued as (insert into ${outgoingMail} (id, brand_id, sender_id, kind, newsletter_id, contact_id, next_attempt_at, unproven)
        select gen_random_uuid(), n.brand_id, b.id, 'newsletter', n.id, p.id, now() - interval '1 day', ${unprovenSql(sql`n.brand_id`)}
          from due d join ${newsletter} n on n.series_id = d.series_id and n.position = d.next_position join ${brandSender} b on b.brand_id = n.brand_id and b.stream = 'marketing'
            join lateral (select c.id, c.email, exists (select 1 from ${subscription} u where u.contact_id = c.id and u.confirmed_at is not null) as confirmed from ${contact} c where c.id = d.contact_id) p on true
        on conflict do nothing)
    update ${seriesRun} r set next_position = r.next_position + 1, next_at = null from due d
      join ${newsletter} n on n.series_id = d.series_id and n.position = d.next_position join ${brandSender} b on b.brand_id = n.brand_id and b.stream = 'marketing'
      where r.series_id = d.series_id and r.contact_id = d.contact_id`);
}
