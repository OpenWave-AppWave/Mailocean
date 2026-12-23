import { asc, eq, sql, type SQL } from "drizzle-orm";
import { campaignStep, campaignVariant } from "@/db/schema";
import { dmarcFailures } from "@/lib/dmarc";
import { db } from "@/lib/db";
import { LEAD_CATEGORIES } from "@/lib/replies";
import { HARD } from "@/lib/send-guard";
import { startOfDay } from "@/lib/time";

// The zone of mailbox day limits (sending.ts): a "day" means the same everywhere in the app.
const ZONE = "Europe/Warsaw";
const DAY_MS = 86_400_000;
export const PERIODS = [7, 30, 90] as const;
export type Period = (typeof PERIODS)[number];
const MAX_RANGE_DAYS = 366;
// Longer ranges are charted by week, so a bar is still wide enough to read.
const WEEKLY_FROM_DAYS = 63;

// ---- Range

export type Range = {
  from: Date;
  /** Exclusive. */
  to: Date;
  days: number;
  preset: Period | null;
  /** The same length right before, for the arrows. */
  previous: { from: Date; to: Date };
  /** Chart buckets (YYYY-MM-DD of the day or of the week's Monday), oldest first. */
  buckets: string[];
  weekly: boolean;
};

const dateKey = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A preset (`days` = 7, 30, 90) or `days=custom` with `from`–`to` (YYYY-MM-DD, both days included, at most a year), in
 * Warsaw days. Anything invalid falls back to the last 30 days.
 */
export function statsRange(query: { days?: string; from?: string; to?: string }, now = new Date()): Range {
  const today = startOfDay(ZONE, now);
  let from: Date;
  let to = new Date(today.getTime() + DAY_MS);
  let preset: Period | null = null;
  // A real calendar day only: 2026-13-45 matches the pattern but is no date.
  const day = (value?: string) => {
    const at = ISO_DATE.test(value ?? "") ? new Date(`${value}T12:00:00Z`) : null;
    return at && !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === value ? startOfDay(ZONE, at) : null;
  };
  const start = query.days === "custom" ? day(query.from) : null;
  const end = query.days === "custom" ? day(query.to) : null;
  if (start && end && start <= end && end <= today && (end.getTime() - start.getTime()) / DAY_MS < MAX_RANGE_DAYS) {
    from = start;
    to = new Date(end.getTime() + DAY_MS);
  } else {
    preset = (PERIODS as readonly number[]).includes(Number(query.days)) ? (Number(query.days) as Period) : 30;
    from = startOfDay(ZONE, new Date(today.getTime() - (preset - 1) * DAY_MS + 12 * 3_600_000));
  }
  const days = Math.round((to.getTime() - from.getTime()) / DAY_MS);
  const weekly = days >= WEEKLY_FROM_DAYS;
  const buckets: string[] = [];
  for (let i = 0; i < days; i++) {
    const day = new Date(from.getTime() + i * DAY_MS + 12 * 3_600_000);
    const key = weekly ? dateKey(new Date(day.getTime() - ((day.getUTCDay() + 6) % 7) * DAY_MS)) : dateKey(day);
    if (buckets.at(-1) !== key) buckets.push(key);
  }
  return { from, to, days, preset, previous: { from: new Date(from.getTime() - (to.getTime() - from.getTime())), to: from }, buckets, weekly };
}

/** The page query for a range (and scope), for CSV links. */
export function statsQuery(range: Range, scope: Scope = {}) {
  const query = new URLSearchParams(range.preset ? { days: String(range.preset) } : { days: "custom", from: dateKey(range.from), to: dateKey(new Date(range.to.getTime() - DAY_MS)) });
  if (scope.campaignId) query.set("campaign", scope.campaignId);
  if (scope.mailboxId) query.set("mailbox", scope.mailboxId);
  return query.toString();
}

/** What the period form starts with. */
export function rangeFormProps(range: Range, now = new Date()) {
  return { preset: range.preset, from: dateKey(range.from), to: dateKey(new Date(range.to.getTime() - DAY_MS)), today: dateKey(now) };
}

// ---- Scope

/** Everything, one campaign, or one mailbox. */
export type Scope = { campaignId?: string; mailboxId?: string };

const scoped = (scope: Scope, alias: string) =>
  scope.campaignId ? sql`and ${sql.raw(alias)}.campaign_id = ${scope.campaignId}` : scope.mailboxId ? sql`and ${sql.raw(alias)}.mailbox_id = ${scope.mailboxId}` : sql``;
/** Contacts this scope wrote to (for lead and unsubscribe events, which carry no campaign). */
const contactInScope = (scope: Scope, contactColumn: SQL) =>
  scope.campaignId || scope.mailboxId ? sql`and exists (select 1 from sent_message s where s.contact_id = ${contactColumn} and s.status = 'sent' ${scoped(scope, "s")})` : sql``;
const local = (column: string) => sql.raw(`((${column} at time zone 'UTC') at time zone '${ZONE}')`);
const positiveList = sql.join(
  LEAD_CATEGORIES.map((c) => sql`${c}`),
  sql`, `,
);

async function rows<T>(query: SQL) {
  return (await db.execute<T & Record<string, unknown>>(query)).rows;
}
const num = (v: unknown) => Number(v ?? 0);

// ---- Totals

export type Totals = {
  sent: number;
  contacted: number;
  replied: number;
  positive: number;
  bouncedHard: number;
  bouncedSoft: number;
  /** What alerts go by, as the sending guard counts it: anybody can write a bounce report for a message they got. */
  alarming: number;
  failed: number;
  unsubscribed: number;
};

const ALARMING = sql`count(*) filter (where s.status = 'failed' and s.error like 'smtp_5%') + count(distinct s.contact_id) filter (where s.status = 'sent' and ${HARD})`;

async function totals(scope: Scope, from: Date, to: Date): Promise<Totals> {
  const [out] = await rows<{ sent: number; contacted: number; rejected: number; failed: number; alarming: number }>(sql`
    select count(*) filter (where s.status = 'sent') as sent,
      count(*) filter (where s.status = 'sent' and s.step_index = 0) as contacted,
      count(*) filter (where s.status = 'failed' and s.error like 'smtp_5%') as rejected,
      count(*) filter (where s.status = 'failed' and (s.error is null or s.error not like 'smtp_5%')) as failed,
      ${ALARMING} as alarming
    from sent_message s where s.sent_at >= ${from} and s.sent_at < ${to} ${scoped(scope, "s")}`);
  const [back] = await rows<{ replied: number; positive: number; hard: number; soft: number }>(sql`
    select count(distinct r.contact_id) filter (where r.kind = 'reply') as replied,
      count(distinct r.contact_id) filter (where r.kind = 'reply' and r.category in (${positiveList})) as positive,
      count(*) filter (where r.kind = 'bounce' and r.body is distinct from 'Delivery status: temporary') as hard,
      count(*) filter (where r.kind = 'bounce' and r.body = 'Delivery status: temporary') as soft
    from reply r where r.received_at >= ${from} and r.received_at < ${to} ${scoped(scope, "r")}`);
  // Opt-outs by link or by reply (no member behind them); for a campaign or mailbox, of contacts it wrote to.
  const [opt] = await rows<{ total: number }>(sql`
    select count(*) as total from suppression x
    where x.kind = 'email' and not x.newsletter and x.created_by_id is null and x.created_at >= ${from} and x.created_at < ${to}
    ${scope.campaignId || scope.mailboxId ? sql`and exists (select 1 from contact c join sent_message s on s.contact_id = c.id where c.email = x.value and s.status = 'sent' ${scoped(scope, "s")})` : sql``}`);
  return {
    sent: num(out.sent),
    contacted: num(out.contacted),
    replied: num(back.replied),
    positive: num(back.positive),
    bouncedHard: num(out.rejected) + num(back.hard),
    bouncedSoft: num(back.soft),
    alarming: num(out.alarming),
    failed: num(out.failed),
    unsubscribed: num(opt.total),
  };
}

// ---- Funnel

async function funnel(scope: Scope, from: Date, to: Date, t: Totals) {
  const [enrolled] = await rows<{ total: number }>(sql`
    select count(*) as total from campaign_contact cc where cc.enrolled_at >= ${from} and cc.enrolled_at < ${to}
    ${scope.campaignId ? sql`and cc.campaign_id = ${scope.campaignId}` : scope.mailboxId ? sql`and cc.mailbox_id = ${scope.mailboxId}` : sql``}`);
  // A meeting counts once per contact, also when the lead went straight to a proposal or a win.
  const [leads] = await rows<{ meetings: number; won: number; value: number }>(sql`
    select count(distinct e.contact_id) filter (where e.to_stage in ('meeting', 'proposal', 'won')) as meetings,
      count(distinct e.contact_id) filter (where e.to_stage = 'won') as won,
      coalesce((select sum(c.lead_value) from contact c where c.id in (
        select w.contact_id from lead_event w where w.to_stage = 'won' and w.created_at >= ${from} and w.created_at < ${to})
        ${contactInScope(scope, sql.raw('"c"."id"'))}), 0) as value
    from lead_event e where e.created_at >= ${from} and e.created_at < ${to} ${contactInScope(scope, sql.raw('"e"."contact_id"'))}`);
  return { enrolled: num(enrolled.total), contacted: t.contacted, replied: t.replied, positive: t.positive, meetings: num(leads.meetings), won: num(leads.won), wonValue: num(leads.value) };
}

// ---- Over time

export async function series(scope: Scope, range: Range) {
  const bucket = (column: string) =>
    range.weekly ? sql`to_char(date_trunc('week', ${local(column)}), 'YYYY-MM-DD')` : sql`to_char(${local(column)}, 'YYYY-MM-DD')`;
  const out = await rows<{ b: string; sent: number; bounced: number }>(sql`
    select ${bucket("s.sent_at")} as b, count(*) filter (where s.status = 'sent') as sent,
      count(*) filter (where s.status = 'failed' and s.error like 'smtp_5%') as bounced
    from sent_message s where s.sent_at >= ${range.from} and s.sent_at < ${range.to} ${scoped(scope, "s")} group by 1`);
  const back = await rows<{ b: string; replied: number; bounced: number }>(sql`
    select ${bucket("r.received_at")} as b, count(*) filter (where r.kind = 'reply') as replied, count(*) filter (where r.kind = 'bounce') as bounced
    from reply r where r.received_at >= ${range.from} and r.received_at < ${range.to} ${scoped(scope, "r")} group by 1`);
  const o = new Map(out.map((r) => [r.b, r]));
  const i = new Map(back.map((r) => [r.b, r]));
  return range.buckets.map((b) => ({ bucket: b, sent: num(o.get(b)?.sent), replied: num(i.get(b)?.replied), bounced: num(o.get(b)?.bounced) + num(i.get(b)?.bounced) }));
}

// ---- Timing

async function timing(scope: Scope, from: Date, to: Date) {
  const heat = await rows<{ dow: number; hour: number; total: number }>(sql`
    select extract(isodow from ${local("r.received_at")})::int as dow, extract(hour from ${local("r.received_at")})::int as hour, count(*) as total
    from reply r where r.kind = 'reply' and r.received_at >= ${from} and r.received_at < ${to} ${scoped(scope, "r")} group by 1, 2`);
  // From the first message of the enrolment to its first reply, for replies that arrived in the period.
  const [median] = await rows<{ hours: number | null }>(sql`
    with first_reply as (
      select distinct on (r.campaign_contact_id) r.campaign_contact_id, r.received_at
      from reply r where r.kind = 'reply' and r.campaign_contact_id is not null and r.received_at < ${to} ${scoped(scope, "r")}
      order by r.campaign_contact_id, r.received_at
    ), in_period as (
      select * from first_reply where received_at >= ${from}
    )
    select percentile_cont(0.5) within group (order by extract(epoch from f.received_at - s.first_sent) / 3600) as hours
    from in_period f
    join (
      select campaign_contact_id, min(sent_at) as first_sent from sent_message
      where status = 'sent' and campaign_contact_id in (select campaign_contact_id from in_period) group by 1
    ) s on s.campaign_contact_id = f.campaign_contact_id
    where f.received_at >= s.first_sent`);
  return { heatmap: heat.map((h) => ({ dow: num(h.dow), hour: num(h.hour), total: num(h.total) })), medianHours: median.hours === null ? null : Number(median.hours) };
}

// ---- Tables

const sparkBuckets = (range: Range) => (range.weekly ? range.buckets : range.buckets.slice(-30));

/** `withSparks`: also the small trend line per campaign, for the panel. */
export async function campaignTable(scope: Scope, range: Range, withSparks = true) {
  const list = await rows<{ id: string; name: string; status: string; sent: number; contacted: number; rejected: number }>(sql`
    select c.id, c.name, c.status,
      count(*) filter (where s.status = 'sent') as sent,
      count(*) filter (where s.status = 'sent' and s.step_index = 0) as contacted,
      count(*) filter (where s.status = 'failed' and s.error like 'smtp_5%') as rejected
    from sent_message s join campaign c on c.id = s.campaign_id
    where s.sent_at >= ${range.from} and s.sent_at < ${range.to} ${scoped(scope, "s")}
    group by c.id order by 4 desc, lower(c.name) limit 200`);
  if (list.length === 0) return [];
  const ids = sql.join(
    list.map((c) => sql`${c.id}`),
    sql`, `,
  );
  const back = await rows<{ id: string; replied: number; positive: number; reports: number }>(sql`
    select r.campaign_id as id, count(distinct r.contact_id) filter (where r.kind = 'reply') as replied,
      count(distinct r.contact_id) filter (where r.kind = 'reply' and r.category in (${positiveList})) as positive,
      count(*) filter (where r.kind = 'bounce') as reports
    from reply r where r.campaign_id in (${ids}) and r.received_at >= ${range.from} and r.received_at < ${range.to} ${scoped(scope, "r")} group by 1`);
  const spark = !withSparks ? null : await sparks(sql`s.campaign_id`, sql`s.campaign_id in (${ids}) ${scoped(scope, "s")}`, range);
  const by = new Map(back.map((r) => [r.id, r]));
  return list.map((c) => {
    const r = by.get(c.id);
    return {
      id: c.id,
      name: c.name,
      status: c.status,
      sent: num(c.sent),
      contacted: num(c.contacted),
      replied: num(r?.replied),
      positive: num(r?.positive),
      bounced: num(c.rejected) + num(r?.reports),
      spark: spark?.get(c.id) ?? [],
    };
  });
}

export async function mailboxTable(scope: Scope, range: Range) {
  const list = await rows<{ id: string; email: string; paused: boolean; status: string; sent: number; rejected: number; alarming: number }>(sql`
    select m.id, m.email, m.paused, m.status,
      count(*) filter (where s.status = 'sent') as sent,
      count(*) filter (where s.status = 'failed' and s.error like 'smtp_5%') as rejected,
      ${ALARMING} as alarming
    from sent_message s join mailbox m on m.id = s.mailbox_id
    where s.sent_at >= ${range.from} and s.sent_at < ${range.to} ${scoped(scope, "s")}
    group by m.id order by 5 desc, m.email limit 500`);
  if (list.length === 0) return [];
  const ids = sql.join(
    list.map((m) => sql`${m.id}`),
    sql`, `,
  );
  const back = await rows<{ id: string; replied: number; reports: number }>(sql`
    select r.mailbox_id as id, count(distinct r.contact_id) filter (where r.kind = 'reply') as replied, count(*) filter (where r.kind = 'bounce') as reports
    from reply r where r.mailbox_id in (${ids}) and r.received_at >= ${range.from} and r.received_at < ${range.to} ${scoped(scope, "r")} group by 1`);
  const warm = await warmupPlacement(sql`w.to_mailbox_id in (${ids})`, range);
  const spark = await sparks(sql`s.mailbox_id`, sql`s.mailbox_id in (${ids}) ${scoped(scope, "s")}`, range);
  const by = new Map(back.map((r) => [r.id, r]));
  return list.map((m) => {
    const r = by.get(m.id);
    return {
      id: m.id,
      email: m.email,
      paused: m.paused,
      working: m.status === "ok",
      sent: num(m.sent),
      replied: num(r?.replied),
      bounced: num(m.rejected) + num(r?.reports),
      alarming: num(m.alarming),
      warmup: warm.get(m.id) ?? null,
      spark: spark.get(m.id) ?? [],
    };
  });
}

/** Daily (or weekly) sends per row id, for the small line in each table row. */
async function sparks(key: SQL, where: SQL, range: Range) {
  const buckets = sparkBuckets(range);
  const start = range.weekly ? range.from : new Date(Math.max(range.from.getTime(), range.to.getTime() - 30 * DAY_MS));
  const bucket = range.weekly ? sql`to_char(date_trunc('week', ${local("s.sent_at")}), 'YYYY-MM-DD')` : sql`to_char(${local("s.sent_at")}, 'YYYY-MM-DD')`;
  const found = await rows<{ id: string; b: string; sent: number }>(sql`
    select ${key} as id, ${bucket} as b, count(*) as sent from sent_message s
    where s.status = 'sent' and s.sent_at >= ${start} and s.sent_at < ${range.to} and ${where} group by 1, 2`);
  const out = new Map<string, number[]>();
  for (const row of found) {
    const line = out.get(row.id) ?? buckets.map(() => 0);
    const at = buckets.indexOf(row.b);
    if (at >= 0) line[at] = num(row.sent);
    out.set(row.id, line);
  }
  return out;
}

/** Where warm-up messages to these mailboxes landed (checked ones only). */
async function warmupPlacement(where: SQL, range: Range) {
  const found = await rows<{ id: string; inbox: number; spam: number; missing: number }>(sql`
    select w.to_mailbox_id as id, count(*) filter (where w.placement = 'inbox') as inbox,
      count(*) filter (where w.placement = 'spam') as spam, count(*) filter (where w.placement = 'missing') as missing
    from warmup_message w where w.placement is not null and w.sent_at >= ${range.from} and w.sent_at < ${range.to} and ${where} group by 1`);
  return new Map(found.map((w) => [w.id, { inbox: num(w.inbox), spam: num(w.spam), missing: num(w.missing) }]));
}

export async function memberTable(scope: Scope, range: Range) {
  const found = await rows<{ id: string; name: string; sent: number; contacted: number; replied: number; positive: number; answers: number; won: number; value: number }>(sql`
    with sent_by as (
      select c.created_by_id as id, count(*) filter (where s.status = 'sent') as sent,
        count(*) filter (where s.status = 'sent' and s.step_index = 0) as contacted
      from sent_message s join campaign c on c.id = s.campaign_id
      where s.sent_at >= ${range.from} and s.sent_at < ${range.to} ${scoped(scope, "s")} group by 1
    ), replied_by as (
      select c.created_by_id as id, count(distinct r.contact_id) filter (where r.kind = 'reply') as replied,
        count(distinct r.contact_id) filter (where r.kind = 'reply' and r.category in (${positiveList})) as positive
      from reply r join campaign c on c.id = r.campaign_id
      where r.received_at >= ${range.from} and r.received_at < ${range.to} ${scoped(scope, "r")} group by 1
    ), answers_by as (
      select m.sent_by_id as id, count(*) as answers from member_message m
      where m.status = 'sent' and m.sent_at >= ${range.from} and m.sent_at < ${range.to} ${scoped(scope, "m")} group by 1
    ), won_by as (
      select c.lead_owner_id as id, count(distinct c.id) as won, coalesce(sum(c.lead_value), 0) as value from contact c
      where c.id in (select e.contact_id from lead_event e where e.to_stage = 'won' and e.created_at >= ${range.from} and e.created_at < ${range.to})
      ${contactInScope(scope, sql.raw('"c"."id"'))} group by 1
    )
    select u.id, u.name, coalesce(s.sent, 0) as sent, coalesce(s.contacted, 0) as contacted, coalesce(r.replied, 0) as replied,
      coalesce(r.positive, 0) as positive, coalesce(a.answers, 0) as answers, coalesce(w.won, 0) as won, coalesce(w.value, 0) as value
    from "user" u left join sent_by s on s.id = u.id left join replied_by r on r.id = u.id left join answers_by a on a.id = u.id left join won_by w on w.id = u.id
    where s.id is not null or r.id is not null or a.id is not null or w.id is not null
    order by 3 desc, lower(u.name)`);
  return found.map((m) => ({ id: m.id, name: m.name, sent: num(m.sent), contacted: num(m.contacted), replied: num(m.replied), positive: num(m.positive), answers: num(m.answers), won: num(m.won), wonValue: num(m.value) }));
}

export const SEGMENTS = ["industry", "country", "source", "title"] as const;
export type Segment = (typeof SEGMENTS)[number];

/** Reply rate by a contact property; the 8 groups with most new contacts, the rest summed as "other". */
export async function segmentTable(scope: Scope, range: Range, segment: Segment) {
  const value =
    segment === "title"
      ? sql`nullif(trim(c.title), '')`
      : segment === "source"
        ? sql`case when c.custom_fields ->> 'source' in ('Apollo', 'Google Maps') then c.custom_fields ->> 'source' when c.import_id is not null then 'import' else 'manual' end`
        : sql`nullif(trim(c.custom_fields ->> ${segment}), '')`;
  const found = await rows<{ v: string | null; contacted: number; replied: number; positive: number }>(sql`
    with contacted as (
      select distinct s.contact_id from sent_message s
      where s.status = 'sent' and s.step_index = 0 and s.sent_at >= ${range.from} and s.sent_at < ${range.to} ${scoped(scope, "s")}
    )
    select ${value} as v, count(*) as contacted,
      count(*) filter (where exists (select 1 from reply r where r.contact_id = c.id and r.kind = 'reply' and r.received_at >= ${range.from} and r.received_at < ${range.to} ${scoped(scope, "r")})) as replied,
      count(*) filter (where exists (select 1 from reply r where r.contact_id = c.id and r.kind = 'reply' and r.category in (${positiveList}) and r.received_at >= ${range.from} and r.received_at < ${range.to} ${scoped(scope, "r")})) as positive
    from contacted x join contact c on c.id = x.contact_id group by 1 order by 2 desc`);
  const groups = found.map((r) => ({ value: r.v, contacted: num(r.contacted), replied: num(r.replied), positive: num(r.positive) }));
  const top = groups.filter((g) => g.value !== null).slice(0, 8);
  const rest = groups.filter((g) => !top.includes(g));
  if (rest.length) top.push(rest.reduce((sum, g) => ({ value: null, contacted: sum.contacted + g.contacted, replied: sum.replied + g.replied, positive: sum.positive + g.positive }), { value: null, contacted: 0, replied: 0, positive: 0 }));
  return top;
}

// ---- A/B

/**
 * Two-proportion z-test (pooled), two-sided. Returns the p-value, or null when a side has no sends.
 * Used to call an A/B winner only when the difference is unlikely to be chance (p < 0.05).
 */
export function abPValue(a: { sent: number; replied: number }, b: { sent: number; replied: number }) {
  if (a.sent === 0 || b.sent === 0) return null;
  const pooled = (a.replied + b.replied) / (a.sent + b.sent);
  const se = Math.sqrt(pooled * (1 - pooled) * (1 / a.sent + 1 / b.sent));
  if (se === 0) return 1;
  const z = Math.abs(a.replied / a.sent - b.replied / b.sent) / se;
  return 2 * (1 - normalCdf(z));
}

// Abramowitz–Stegun 7.1.26: accurate to 1.5e-7, plenty for a 0.05 threshold.
function normalCdf(z: number) {
  const t = 1 / (1 + 0.3275911 * (z / Math.SQRT2));
  const erf = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-((z / Math.SQRT2) ** 2));
  return 0.5 * (1 + erf);
}

const MIN_AB_SENT = 30;

/**
 * Results per step and variant for the period. A contact's first reply counts for the message it answered or,
 * without a thread match, the last message sent to them before it. `winner` marks the best variant of a step when it
 * beats every other one with p < 0.05 and at least 30 sends each.
 */
export async function variantStats(campaignId: string, range?: { from: Date; to: Date }) {
  const variants = await db
    .select({ id: campaignVariant.id, step: campaignStep.position, position: campaignVariant.position })
    .from(campaignVariant)
    .innerJoin(campaignStep, eq(campaignStep.id, campaignVariant.stepId))
    .where(eq(campaignStep.campaignId, campaignId))
    .orderBy(asc(campaignStep.position), asc(campaignVariant.position));
  const within = (column: string) => (range ? sql`and ${sql.raw(column)} >= ${range.from} and ${sql.raw(column)} < ${range.to}` : sql``);
  const sentRows = await rows<{ variant_id: string | null; sent: number }>(sql`
    select s.variant_id, count(*) as sent from sent_message s where s.campaign_id = ${campaignId} and s.status = 'sent' ${within("s.sent_at")} group by 1`);
  const replyRows = await rows<{ variant_id: string | null; replied: number; positive: number }>(sql`
    with first_reply as (
      select distinct on (r.contact_id) r.contact_id, r.category, r.received_at,
        coalesce(r.sent_message_id, (
          select s.id from sent_message s
          where s.campaign_contact_id = r.campaign_contact_id and s.status = 'sent' and s.sent_at <= r.received_at
          order by s.sent_at desc limit 1
        )) as sent_id
      from reply r
      where r.campaign_id = ${campaignId} and r.kind = 'reply'
      order by r.contact_id, r.received_at
    )
    select s.variant_id, count(*) as replied, count(*) filter (where f.category in (${positiveList})) as positive
    from first_reply f join sent_message s on s.id = f.sent_id where true ${within("f.received_at")} group by s.variant_id`);
  const sentBy = new Map(sentRows.map((r) => [r.variant_id, num(r.sent)]));
  const repliedBy = new Map(replyRows.map((r) => [r.variant_id, r]));
  const list = variants.map((v) => ({ ...v, sent: sentBy.get(v.id) ?? 0, replied: num(repliedBy.get(v.id)?.replied), positive: num(repliedBy.get(v.id)?.positive), winner: false, pValue: null as number | null }));
  for (const step of new Set(list.map((v) => v.step))) {
    const rivals = list.filter((v) => v.step === step);
    if (rivals.length < 2) continue;
    const best = rivals.reduce((a, b) => (b.sent && (!a.sent || b.replied / b.sent > a.replied / a.sent) ? b : a));
    const others = rivals.filter((v) => v !== best);
    const ps = others.map((o) => abPValue(best, o));
    if (best.sent >= MIN_AB_SENT && others.every((o) => o.sent >= MIN_AB_SENT && o.replied / o.sent < best.replied / best.sent)) {
      const worst = Math.max(...ps.map((p) => p ?? 1));
      best.pValue = worst;
      best.winner = worst < 0.05;
    }
  }
  return list;
}

/** Sends to addresses the verification service called catch-all or unknown, and their hard bounces (feature 025). */
async function riskySends(scope: Scope, from: Date, to: Date) {
  const [out] = await rows<{ sent: number; bounced: number }>(sql`
    select count(*) filter (where s.status = 'sent') as sent,
      count(*) filter (where (s.status = 'failed' and s.error like 'smtp_5%') or exists (select 1 from reply r where r.sent_message_id = s.id and r.kind = 'bounce' and r.body is distinct from 'Delivery status: temporary')) as bounced
    from sent_message s join contact c on c.id = s.contact_id
    where c.verification in ('catch_all', 'unknown') and s.sent_at >= ${from} and s.sent_at < ${to} ${scoped(scope, "s")}`);
  return { sent: num(out.sent), bounced: num(out.bounced) };
}

// ---- Alerts

export type Alert =
  | { kind: "bounce_rate"; rate: number; sent: number }
  | { kind: "mailbox_bounce"; id: string; email: string; rate: number; paused: boolean }
  | { kind: "mailbox_spam"; id: string; email: string; rate: number; paused: boolean }
  | { kind: "reply_drop"; now: number; before: number }
  | { kind: "dmarc_fail"; id: string; domain: string; failed: number; messages: number };

// Thresholds: mailbox providers start filtering around 2–5 % bounces; a warm-up spam share above 20 % means trouble.
const BOUNCE_ALERT = 0.03;
const SPAM_ALERT = 0.2;

function alerts(current: Totals, previous: Totals, mailboxes: Awaited<ReturnType<typeof mailboxTable>>): Alert[] {
  const out: Alert[] = [];
  if (current.sent >= 50 && current.alarming / current.sent > BOUNCE_ALERT) out.push({ kind: "bounce_rate", rate: current.alarming / current.sent, sent: current.sent });
  for (const m of mailboxes) {
    if (m.sent >= 30 && m.alarming / m.sent > BOUNCE_ALERT) out.push({ kind: "mailbox_bounce", id: m.id, email: m.email, rate: m.alarming / m.sent, paused: m.paused });
    const placed = m.warmup ? m.warmup.inbox + m.warmup.spam + m.warmup.missing : 0;
    if (m.warmup && placed >= 10 && (m.warmup.spam + m.warmup.missing) / placed > SPAM_ALERT) out.push({ kind: "mailbox_spam", id: m.id, email: m.email, rate: (m.warmup.spam + m.warmup.missing) / placed, paused: m.paused });
  }
  if (previous.contacted >= 50 && current.contacted >= 50 && previous.replied > 0) {
    const now = current.replied / current.contacted;
    const before = previous.replied / previous.contacted;
    if (now < before / 2) out.push({ kind: "reply_drop", now, before });
  }
  return out;
}

// ---- Report

/** Everything a statistics panel shows for a scope and range. Counts and names only, no contact data. */
export async function statsReport(scope: Scope, range: Range) {
  // One query at a time: a statistics load must not take the whole connection pool.
  const current = await totals(scope, range.from, range.to);
  const previous = await totals(scope, range.previous.from, range.previous.to);
  const steps = await funnel(scope, range.from, range.to, current);
  const over = await series(scope, range);
  const categories = await rows<{ category: string | null; total: number }>(sql`
    select r.category, count(distinct r.contact_id) as total from reply r
    where r.kind = 'reply' and r.received_at >= ${range.from} and r.received_at < ${range.to} ${scoped(scope, "r")} group by 1 order by 2 desc`);
  const when = await timing(scope, range.from, range.to);
  const campaigns = scope.campaignId ? [] : await campaignTable(scope, range);
  const mailboxes = scope.mailboxId ? [] : await mailboxTable(scope, range);
  const mailboxWarmup = scope.mailboxId ? ((await warmupPlacement(sql`w.to_mailbox_id = ${scope.mailboxId}`, range)).get(scope.mailboxId) ?? null) : null;
  const members = await memberTable(scope, range);
  const segments: Record<Segment, Awaited<ReturnType<typeof segmentTable>>> = {
    industry: await segmentTable(scope, range, "industry"),
    country: await segmentTable(scope, range, "country"),
    source: await segmentTable(scope, range, "source"),
    title: await segmentTable(scope, range, "title"),
  };
  const variants = scope.campaignId ? await variantStats(scope.campaignId, range) : [];
  const risky = await riskySends(scope, range.from, range.to);
  const flags = alerts(current, previous, mailboxes);
  // DMARC failures concern whole domains: the team-wide view only.
  if (!scope.campaignId && !scope.mailboxId) for (const d of await dmarcFailures()) flags.push({ kind: "dmarc_fail", id: d.id, domain: d.name, failed: d.failed, messages: d.messages });
  if (scope.mailboxId && mailboxWarmup) {
    const placed = mailboxWarmup.inbox + mailboxWarmup.spam + mailboxWarmup.missing;
    if (placed >= 10 && (mailboxWarmup.spam + mailboxWarmup.missing) / placed > SPAM_ALERT) flags.push({ kind: "mailbox_spam", id: scope.mailboxId, email: "", rate: (mailboxWarmup.spam + mailboxWarmup.missing) / placed, paused: false });
  }
  return {
    totals: current,
    previous,
    funnel: steps,
    series: over,
    categories: categories.map((c) => ({ category: c.category, total: num(c.total) })),
    ...when,
    campaigns,
    mailboxes,
    mailboxWarmup,
    members,
    segments,
    variants,
    risky,
    alerts: flags,
  };
}
export type StatsReport = Awaited<ReturnType<typeof statsReport>>;
