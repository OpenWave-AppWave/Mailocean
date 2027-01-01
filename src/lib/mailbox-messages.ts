import { type SQL, sql } from "drizzle-orm";
import { campaign, contact, mailbox, memberMessage, reply, sentMessage, warmupMessage } from "@/db/schema";
import { db } from "@/lib/db";

export const MESSAGE_DIRECTIONS = ["sent", "received"] as const;
export const MESSAGE_TYPES = ["campaign", "answers", "replies", "bounces"] as const;
export const WARMUP_MODES = ["hide", "only"] as const;
export const MESSAGE_PERIODS = [7, 30, 90] as const;
export const MESSAGES_PER_PAGE = 50;

/** Unset direction/type/warm-up mean "all" / "include", so the default view keeps a clean URL. */
export type MessageFilter = {
  direction?: (typeof MESSAGE_DIRECTIONS)[number];
  type?: (typeof MESSAGE_TYPES)[number];
  warmup?: (typeof WARMUP_MODES)[number];
  days: (typeof MESSAGE_PERIODS)[number];
  page: number;
};

export type MailboxMessage = {
  id: string;
  at: Date;
  direction: "sent" | "received";
  type: "campaign" | "answer" | "reply" | "auto_reply" | "bounce" | "junk" | "warmup";
  subject: string;
  // Warm-up rows carry their placement; "waiting" = not checked yet.
  status: "sending" | "sent" | "failed" | "received" | "inbox" | "spam" | "missing" | "waiting";
  error: string | null;
  category: string | null;
  warmupAnswer: boolean;
  contactId: string | null;
  contactEmail: string | null;
  peerMailboxId: string | null;
  peerEmail: string | null;
  campaignId: string | null;
  campaignName: string | null;
  conversationId: string | null;
};

export function parseMessageFilter(get: (key: string) => string | undefined): MessageFilter {
  const pick = <T extends readonly (string | number)[]>(list: T, value: string | undefined) => list.find((v) => String(v) === value) as T[number] | undefined;
  const page = Number(get("page"));
  return {
    direction: pick(MESSAGE_DIRECTIONS, get("direction")),
    type: pick(MESSAGE_TYPES, get("type")),
    warmup: pick(WARMUP_MODES, get("warmup")),
    days: pick(MESSAGE_PERIODS, get("days")) ?? 30,
    page: Number.isInteger(page) && page > 1 ? Math.min(page, 10_000) : 1,
  };
}

// Every branch names and casts its columns: the union takes names from whichever branch comes first, and a column that
// is null in every branch would otherwise be text.
const COLUMNS = [
  ["id", "uuid"],
  ["at", "timestamp"],
  ["direction", "text"],
  ["type", "text"],
  ["subject", "text"],
  ["status", "text"],
  ["error", "text"],
  ["category", "text"],
  ["warmup_answer", "boolean"],
  ["contact_id", "uuid"],
  ["peer_id", "uuid"],
  ["campaign_id", "uuid"],
  ["conversation_id", "uuid"],
] as const;
const columns = (...values: string[]) => sql.raw(values.map((v, i) => `(${v})::${COLUMNS[i][1]} as ${COLUMNS[i][0]}`).join(", "));

/**
 * One select per source, all with the same columns; `where` holds the mailbox guard, the period and the source's
 * own filter, and `at` is the column the source is ordered by (each has a (mailbox, time) index except warm-up arrivals).
 */
function branches(mailboxId: string, filter: MessageFilter, since: Date) {
  const from = sql`${since.toISOString()}::timestamp`;
  const { direction, type, warmup } = filter;
  const sent = direction !== "received";
  const received = direction !== "sent";
  const mail = warmup !== "only";
  const warm = warmup !== "hide" && !type;
  const out: { columns: SQL; source: SQL; where: SQL; at: SQL }[] = [];
  if (mail && sent && (!type || type === "campaign"))
    out.push({
      columns: columns("t.id", "t.sent_at", "'sent'", "'campaign'", "t.subject", "t.status", "t.error", "null", "false", "t.contact_id", "null", "t.campaign_id", "null"),
      source: sql`${sentMessage} t`,
      where: sql`t.mailbox_id = ${mailboxId} and t.sent_at >= ${from}`,
      at: sql`t.sent_at`,
    });
  if (mail && sent && (!type || type === "answers"))
    out.push({
      columns: columns("t.id", "t.sent_at", "'sent'", "'answer'", "t.subject", "t.status", "t.error", "null", "false", "t.contact_id", "null", "t.campaign_id", "t.reply_id"),
      source: sql`${memberMessage} t`,
      where: sql`t.mailbox_id = ${mailboxId} and t.sent_at >= ${from}`,
      at: sql`t.sent_at`,
    });
  if (mail && received && type !== "campaign" && type !== "answers")
    out.push({
      columns: columns("t.id", "t.received_at", "'received'", "t.kind", "t.subject", "'received'", "null", "t.category", "false", "t.contact_id", "null", "t.campaign_id", "t.id"),
      source: sql`${reply} t`,
      where: sql`t.mailbox_id = ${mailboxId} and t.received_at >= ${from}${type === "replies" ? sql` and t.kind in ('reply', 'auto_reply', 'junk')` : type === "bounces" ? sql` and t.kind = 'bounce'` : sql``}`,
      at: sql`t.received_at`,
    });
  if (warm && sent)
    out.push({
      columns: columns("t.id", "t.sent_at", "'sent'", "'warmup'", "t.subject", "case when t.status = 'sent' then coalesce(t.placement, 'waiting') else t.status end", "t.error", "null", "t.parent_id is not null", "null", "t.to_mailbox_id", "null", "null"),
      source: sql`${warmupMessage} t`,
      where: sql`t.from_mailbox_id = ${mailboxId} and t.sent_at >= ${from}`,
      at: sql`t.sent_at`,
    });
  // Only mail that actually went out can arrive; its time is the send time (arrival is not recorded).
  if (warm && received)
    out.push({
      columns: columns("t.id", "t.sent_at", "'received'", "'warmup'", "t.subject", "coalesce(t.placement, 'waiting')", "null", "null", "t.parent_id is not null", "null", "t.from_mailbox_id", "null", "null"),
      source: sql`${warmupMessage} t`,
      where: sql`t.to_mailbox_id = ${mailboxId} and t.status = 'sent' and t.sent_at >= ${from}`,
      at: sql`t.sent_at`,
    });
  return out;
}

type Row = {
  id: string;
  at: Date;
  direction: MailboxMessage["direction"];
  type: MailboxMessage["type"];
  subject: string;
  status: MailboxMessage["status"];
  error: string | null;
  category: string | null;
  warmup_answer: boolean;
  contact_id: string | null;
  contact_email: string | null;
  peer_id: string | null;
  peer_email: string | null;
  campaign_id: string | null;
  campaign_name: string | null;
  conversation_id: string | null;
};

/**
 * What a mailbox sent and received, newest first: campaign steps, hand-written answers, replies/auto-replies/bounces
 * and warm-up traffic both ways. Subjects only, never bodies. Each source is cut to the rows the page can need before
 * the union is sorted, so a mailbox with thousands of warm-up messages stays cheap.
 */
export async function mailboxMessages(mailboxId: string, filter: MessageFilter, now = new Date()) {
  const parts = branches(mailboxId, filter, new Date(now.getTime() - filter.days * 86_400_000));
  if (parts.length === 0) return { rows: [] as MailboxMessage[], total: 0, page: 1, pages: 1 };
  const counted = await db.execute<{ total: string }>(
    sql`select ${sql.join(
      parts.map((p) => sql`(select count(*) from ${p.source} where ${p.where})`),
      sql` + `,
    )} as total`,
  );
  const total = Number(counted.rows[0]?.total ?? 0);
  const pages = Math.max(1, Math.ceil(total / MESSAGES_PER_PAGE));
  const page = Math.min(filter.page, pages);
  if (total === 0) return { rows: [] as MailboxMessage[], total, page, pages };
  const offset = (page - 1) * MESSAGES_PER_PAGE;
  const depth = offset + MESSAGES_PER_PAGE;
  const union = sql.join(
    parts.map((p) => sql`(select ${p.columns} from ${p.source} where ${p.where} order by ${p.at} desc, t.id desc limit ${depth})`),
    sql` union all `,
  );
  // Stored times are UTC wall-clock; "at time zone 'UTC'" hands the driver a timestamptz it reads correctly.
  const result = await db.execute<Row>(sql`
    select u.id, u.at at time zone 'UTC' as at, u.direction, u.type, u.subject, u.status, u.error, u.category, u.warmup_answer,
      u.contact_id, c.email as contact_email, u.peer_id, m.email as peer_email, u.campaign_id, k.name as campaign_name, u.conversation_id
    from (select * from (${union}) x order by at desc, id desc limit ${MESSAGES_PER_PAGE} offset ${offset}) u
    left join ${contact} c on c.id = u.contact_id
    left join ${mailbox} m on m.id = u.peer_id
    left join ${campaign} k on k.id = u.campaign_id
    order by u.at desc, u.id desc`);
  return {
    rows: result.rows.map(
      (r): MailboxMessage => ({
        id: r.id,
        at: new Date(r.at),
        direction: r.direction,
        type: r.type,
        subject: r.subject,
        status: r.status,
        error: r.error,
        category: r.category,
        warmupAnswer: r.warmup_answer,
        contactId: r.contact_id,
        contactEmail: r.contact_email,
        peerMailboxId: r.peer_id,
        peerEmail: r.peer_email,
        campaignId: r.campaign_id,
        campaignName: r.campaign_name,
        conversationId: r.conversation_id,
      }),
    ),
    total,
    page,
    pages,
  };
}
