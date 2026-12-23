import { gunzipSync, inflateRawSync } from "node:zlib";
import { and, eq, lt, sql } from "drizzle-orm";
import { dmarcReport, type DmarcRow, mailbox, sendingDomain } from "@/db/schema";
import { toStorable } from "@/lib/contact-import";
import { db } from "@/lib/db";

// Feature 025: DMARC aggregate (rua) reports, read from a connected mailbox and summarised per domain.

/** Subject of aggregate reports (RFC 7489 §7.2.1.1): "Report Domain: … Submitter: … Report-ID: …". */
export const isReportSubject = (subject: string) => /^\s*report domain:/i.test(subject);

// Reports are small (kilobytes); anything bigger unpacked is not one, or is a zip bomb.
const MAX_XML = 2 * 1024 * 1024;

/** The XML inside a report attachment: gzip, zip (first file) or plain XML; null for anything else. */
export function unpackReport(content: Buffer): string | null {
  try {
    if (content[0] === 0x1f && content[1] === 0x8b) return gunzipSync(content, { maxOutputLength: MAX_XML }).toString("utf8");
    if (content.length > 30 && content.readUInt32LE(0) === 0x04034b50) return unzipFirst(content);
    const text = content.subarray(0, MAX_XML).toString("utf8");
    return /^\s*(<\?xml|<feedback)/.test(text) ? text : null;
  } catch {
    return null;
  }
}

/** The first file of a zip archive, found through the central directory (sizes in local headers may be zero). */
function unzipFirst(zip: Buffer): string | null {
  let end = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 65_535); i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) return null;
  const central = zip.readUInt32LE(end + 16);
  if (zip.readUInt32LE(central) !== 0x02014b50) return null;
  const method = zip.readUInt16LE(central + 10);
  const size = zip.readUInt32LE(central + 20);
  const local = zip.readUInt32LE(central + 42);
  if (zip.readUInt32LE(local) !== 0x04034b50) return null;
  const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
  const data = zip.subarray(start, start + size);
  const file = method === 0 ? data.subarray(0, MAX_XML) : method === 8 ? inflateRawSync(data, { maxOutputLength: MAX_XML }) : null;
  return file ? file.toString("utf8") : null;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const text = (value: string) => toStorable(value.replace(/&(amp|lt|gt|quot|apos);/g, (_, name: string) => ENTITIES[name])).trim().slice(0, 255);

/**
 * The content of the first <name>…</name> from `from` on, and where it ends. indexOf only: reports come from anyone,
 * and a lazy regex over an unclosed tag would scan the rest of the text once per opening (minutes of blocked worker).
 */
function element(xml: string, name: string, from = 0): { inner: string; end: number } | null {
  const start = xml.indexOf(`<${name}>`, from);
  if (start < 0) return null;
  const close = xml.indexOf(`</${name}>`, start);
  return close < 0 ? null : { inner: xml.slice(start + name.length + 2, close), end: close + name.length + 3 };
}
const block = (xml: string, name: string) => element(xml, name)?.inner ?? "";
const tag = (xml: string, name: string) => {
  const inner = block(xml, name);
  return inner.includes("<") ? "" : text(inner);
};
const result = (value: string) => (value.toLowerCase() === "pass" ? "pass" : "fail");

const MAX_ROWS = 500;
// A report covers a day (at most a week) that has ended; counts are capped so a forged report cannot drown real ones.
const MAX_SPAN_MS = 7 * 86_400_000;
const MAX_COUNT = 1_000_000;

export type AggregateReport = { domain: string; orgName: string; reportId: string; begin: Date; end: Date; rows: DmarcRow[] };

/**
 * Reads an aggregate report. shortcut: tag matching, not a full XML parser; reports are machine-written and flat,
 * a namespaced or unusual report is skipped (null). Upgrade to a parser if receivers we need are missed.
 */
export function parseAggregate(xml: string): AggregateReport | null {
  if (!/<feedback[\s>]/.test(xml)) return null;
  const metadata = block(xml, "report_metadata");
  const range = block(metadata, "date_range");
  const begin = new Date(Number(tag(range, "begin")) * 1000);
  const end = new Date(Number(tag(range, "end")) * 1000);
  const domain = tag(block(xml, "policy_published"), "domain").toLowerCase();
  const orgName = tag(metadata, "org_name");
  const reportId = tag(metadata, "report_id");
  if (!domain || !orgName || !reportId || Number.isNaN(begin.getTime()) || Number.isNaN(end.getTime())) return null;
  const rows: DmarcRow[] = [];
  let read = 0;
  // Those left out count too: a report full of them would be read to its end.
  for (let found = element(xml, "record"); found && read++ < MAX_ROWS; found = element(xml, "record", found.end)) {
    const record = found.inner;
    const row = block(record, "row");
    const evaluated = block(row, "policy_evaluated");
    const ip = tag(row, "source_ip");
    const count = Number(tag(row, "count"));
    if (!/^[0-9a-f:.]{3,45}$/i.test(ip) || !Number.isInteger(count) || count < 0 || count > MAX_COUNT) continue;
    rows.push({
      ip,
      count,
      disposition: tag(evaluated, "disposition") || "none",
      dkim: result(tag(evaluated, "dkim")),
      spf: result(tag(evaluated, "spf")),
      headerFrom: tag(block(record, "identifiers"), "header_from").toLowerCase(),
    });
  }
  return { domain, orgName, reportId, begin, end, rows };
}

/**
 * Stores a report about a domain whose report address is the mailbox it arrived in. Reports are not signed in a way
 * we check, so they are bounded instead: a finished period of at most a week, at most 60 reports per domain a day and five
 * of one name, so that a sender who invents some leaves room for the others.
 */
export async function storeReport(report: AggregateReport, mailboxEmail: string, receivedAt: Date) {
  if (report.end.getTime() > receivedAt.getTime() + 86_400_000 || report.end.getTime() - report.begin.getTime() > MAX_SPAN_MS || report.begin > report.end) return false;
  const [domain] = await db
    .select({ id: sendingDomain.id, today: sql<number>`(select count(*)::int from ${dmarcReport} r where r.domain_id = "sending_domain"."id" and r.created_at > now() - interval '1 day')`, same: sql<number>`(select count(*)::int from ${dmarcReport} r where r.domain_id = "sending_domain"."id" and r.org_name = ${report.orgName} and r.created_at > now() - interval '1 day')` })
    .from(sendingDomain)
    .where(and(eq(sendingDomain.name, report.domain), eq(sendingDomain.dmarcReportEmail, mailboxEmail)));
  if (!domain || domain.today >= 60 || domain.same >= 5) return false;
  const stored = await db
    .insert(dmarcReport)
    .values({ domainId: domain.id, orgName: report.orgName, reportId: report.reportId, beginAt: report.begin, endAt: report.end, rows: report.rows })
    .onConflictDoNothing()
    .returning({ id: dmarcReport.id });
  return stored.length > 0;
}

/** Daily: the screens show 30 days, half a year is enough to look back. */
export const purgeReports = () => db.delete(dmarcReport).where(lt(dmarcReport.createdAt, new Date(Date.now() - 180 * 86_400_000)));

/** Whether a mailbox receives DMARC reports for one of our domains (its address is a domain's rua address). */
export async function isReportMailbox(email: string) {
  const [row] = await db.select({ id: sendingDomain.id }).from(sendingDomain).where(eq(sendingDomain.dmarcReportEmail, email)).limit(1);
  return Boolean(row);
}

/** Whether a report address is one of our mailboxes: only those are read. */
export async function isConnectedMailbox(email: string) {
  const [row] = await db.select({ id: mailbox.id }).from(mailbox).where(eq(mailbox.email, email.toLowerCase())).limit(1);
  return Boolean(row);
}

export type SourceSummary = { ip: string; messages: number; passed: number; dkim: number; spf: number; reporters: string[] };

/** Last 30 days of a domain's reports, by sending server (top 50): messages, DMARC passes (DKIM or SPF aligned), reporters. */
export async function dmarcSummary(domainId: string, days = 30) {
  const recent = sql`r.domain_id = ${domainId} and r.end_at > now() - make_interval(days => ${days})`;
  const [head] = (
    await db.execute(sql`
      select count(distinct r.id)::int as reports, to_char(max(r.end_at), 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as latest,
        coalesce(sum((x->>'count')::bigint), 0) as messages,
        coalesce(sum((x->>'count')::bigint) filter (where x->>'dkim' = 'pass' or x->>'spf' = 'pass'), 0) as passed
      from ${dmarcReport} r left join lateral jsonb_array_elements(r.rows) x on true where ${recent}`)
  ).rows as { reports: number; latest: string | null; messages: string; passed: string }[];
  const sources = (
    await db.execute(sql`
      select x->>'ip' as ip, sum((x->>'count')::bigint) as messages,
        coalesce(sum((x->>'count')::bigint) filter (where x->>'dkim' = 'pass' or x->>'spf' = 'pass'), 0) as passed,
        coalesce(sum((x->>'count')::bigint) filter (where x->>'dkim' = 'pass'), 0) as dkim,
        coalesce(sum((x->>'count')::bigint) filter (where x->>'spf' = 'pass'), 0) as spf,
        (array_agg(distinct r.org_name))[1:5] as reporters
      from ${dmarcReport} r, jsonb_array_elements(r.rows) x where ${recent}
      group by 1 order by 2 desc limit 50`)
  ).rows as { ip: string; messages: string; passed: string; dkim: string; spf: string; reporters: string[] }[];
  return {
    reports: head.reports,
    latest: head.latest ? new Date(head.latest) : null,
    messages: Number(head.messages),
    passed: Number(head.passed),
    sources: sources.map((r) => ({ ip: r.ip, messages: Number(r.messages), passed: Number(r.passed), dkim: Number(r.dkim), spf: Number(r.spf), reporters: r.reporters })),
  };
}

/** Domains whose reports in the last 7 days show at least 10 messages (and over 2 %) failing DMARC, for alerts. */
export async function dmarcFailures() {
  const rows = await db.execute(sql`
    select d.id, d.name, sum((x->>'count')::bigint) as messages,
      sum((x->>'count')::bigint) filter (where x->>'dkim' <> 'pass' and x->>'spf' <> 'pass') as failed
    from ${dmarcReport} r join ${sendingDomain} d on d.id = r.domain_id, jsonb_array_elements(r.rows) x
    where r.end_at > now() - interval '7 days'
    group by d.id, d.name`);
  return (rows.rows as { id: string; name: string; messages: string; failed: string | null }[])
    .map((r) => ({ id: r.id, name: r.name, messages: Number(r.messages), failed: Number(r.failed ?? 0) }))
    .filter((r) => r.failed >= 10 && r.failed / r.messages > 0.02);
}
