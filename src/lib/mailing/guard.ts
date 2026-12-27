import { and, desc, eq, isNull, ne, or, sql } from "drizzle-orm";
import { type AutoPause, brandSender, type MailStream, outgoingMail, subscription } from "@/db/schema";
import { db } from "@/lib/db";
import { isFreeMailDomain } from "@/lib/reply-parse";
import { notify } from "@/lib/send-guard";
import { actorIsActive, type Allowed, type Result } from "@/lib/team";

// Bounces and complaints of the brands' senders. Too many of either, and the SMTP service closes the account: the sender
// stops by itself before that.

/** `small`: until `minimum` is reached, which a small sending never does. */
type Rule = { window: number; minimum: number; rate: number; small?: { minimum: number; rate: number } };
/**
 * Newsletters stop at the rate of cold mailboxes, counted over more messages: a large sending always has a few bounces
 * close to each other. Transactional mail goes to whatever address a visitor types into a form, and when it
 * stops, so do password resets: it takes many more bounces, and spam reports, which any recipient can make up, only tell
 * the member.
 */
const RULES: Record<MailStream, { bounces: Rule; complaints: { minimum: number; rate: number; stops: boolean } }> = {
  marketing: { bounces: { window: 500, minimum: 100, rate: 0.05, small: { minimum: 20, rate: 0.2 } }, complaints: { minimum: 3, rate: 0.003, stops: true } },
  transactional: { bounces: { window: 200, minimum: 100, rate: 0.1 }, complaints: { minimum: 3, rate: 0.003, stops: false } },
};
/** Reports come hours after a message, when a busy sender has sent thousands more: so all of the last days, and at least this many. */
const LOOK_BACK_MS = 3 * 86_400_000;
const AT_LEAST = 1000;
// shortcut: more than this within three days is looked at only in part; count in SQL when a brand sends that much.
const AT_MOST = 5000;
const TELL_AGAIN_MS = 7 * 86_400_000;

/** One person has many addresses: tags, dots at Gmail, and any name at a domain of their own. Everyone erased counts as one. */
function person(address: string | null) {
  if (!address) return "";
  const [local, domain] = address.split("@");
  if (!isFreeMailDomain(domain)) return domain;
  const name = local.split("+")[0];
  return `${/^(gmail|googlemail)\.com$/.test(domain) ? name.replaceAll(".", "") : name}@${domain}`;
}
/** A company has several people, and a report by mail may be made up by one. */
const PER_PERSON = 3;

/** The first window of messages, newest first, with too many bounces. */
function tooMany(bounces: boolean[], { window, minimum, rate, small }: Rule): Omit<AutoPause, "at"> | null {
  let bounced = 0;
  for (let i = 0; i < bounces.length; i++) {
    bounced += Number(bounces[i]) - Number(i >= window && bounces[i - window]);
    const sent = Math.min(i + 1, window);
    if (sent >= minimum && bounced / sent > rate) return { reason: "rate", sent, bounced };
  }
  const sent = bounces.length;
  if (small && sent < minimum && sent >= small.minimum && bounced / sent > small.rate) return { reason: "rate", sent, bounced };
  return null;
}

/** Signed up themselves in the week before: three made-up readers must not stop a brand's newsletters. */
const freshSql = sql<boolean>`exists (select 1 from ${subscription} n where n.contact_id = "outgoing_mail"."contact_id" and n.confirmed_at > "outgoing_mail"."attempted_at" - interval '7 days')`;

/** Runs after refusals, and after bounces and complaints were read. */
export async function guardSender(senderId: string) {
  const [sender] = await db.select().from(brandSender).where(and(eq(brandSender.id, senderId), isNull(brandSender.autoPause)));
  if (!sender) return;
  const newest = await db
    .select({ to: outgoingMail.toEmail, error: outgoingMail.error, bounce: outgoingMail.bounce, at: outgoingMail.attemptedAt, complainedAt: outgoingMail.complainedAt, fresh: freshSql })
    .from(outgoingMail)
    // Not the mails strangers cause with a sign-up form (`enqueue` holds those back by themselves).
    .where(and(eq(outgoingMail.senderId, senderId), ne(outgoingMail.kind, "confirmation"), sql`${outgoingMail.attemptedAt} > coalesce(${sql.param(sender.guardSince, brandSender.guardSince)}::timestamp, '-infinity')`, or(eq(outgoingMail.status, "sent"), and(eq(outgoingMail.status, "failed"), eq(outgoingMail.error, "address_refused")))))
    .orderBy(desc(outgoingMail.attemptedAt))
    .limit(AT_MOST);
  const now = new Date();
  const rows = newest.filter((row, i) => i < AT_LEAST || now.getTime() - (row.at as Date).getTime() < LOOK_BACK_MS);
  const counted = new Map<string, number>();
  const upTo = (times: number, who: string) => {
    counted.set(who, (counted.get(who) ?? 0) + 1);
    return (counted.get(who) as number) <= times;
  };
  // A refusal is what the server said to us, so each address counts.
  const bounced = rows.map((row) => (row.error === "address_refused" ? upTo(1, `refused ${row.to}`) : (row.bounce === "hard" || row.bounce === "refused") && upTo(PER_PERSON, person(row.to))));
  const { bounces, complaints } = RULES[sender.stream];
  const complained = new Set(rows.filter((row) => row.complainedAt && !row.fresh).map((row) => person(row.to))).size;
  const reported = complained >= complaints.minimum && complained / rows.length >= complaints.rate ? { reason: "complaints" as const, sent: rows.length, bounced: complained } : null;
  const target = { id: sender.id, label: sender.fromEmail, ownerId: sender.chosenById, href: `/marketing/brands/${sender.brandId}` };
  const found = tooMany(bounced, bounces) ?? (complaints.stops ? reported : null);
  // Resumed since the messages were read: they count for nothing now.
  const asRead = and(eq(brandSender.id, senderId), isNull(brandSender.autoPause), sender.guardSince ? eq(brandSender.guardSince, sender.guardSince) : isNull(brandSender.guardSince));
  if (found) {
    const pause: AutoPause = { at: now.toISOString(), ...found };
    const [paused] = await db.update(brandSender).set({ autoPause: pause }).where(asRead).returning({ id: brandSender.id });
    if (paused) await notify("sender", target, pause);
  } else if (reported && (!sender.complaintsToldAt || now.getTime() - sender.complaintsToldAt.getTime() > TELL_AGAIN_MS)) {
    const [mine] = await db.update(brandSender).set({ complaintsToldAt: now }).where(and(asRead, sender.complaintsToldAt ? eq(brandSender.complaintsToldAt, sender.complaintsToldAt) : isNull(brandSender.complaintsToldAt))).returning({ id: brandSender.id });
    if (mine) await notify("sender", target, { at: now.toISOString(), ...reported }, true);
  }
}

/** A member looked into it: the sender goes on, and the count starts afresh. Only from the stop they saw. */
export function resumeSender(memberId: string, brandId: string, stream: MailStream, seen: Date, allowed: Allowed = (tx) => actorIsActive(tx, memberId)): Promise<Result> {
  return db.transaction(async (tx): Promise<Result> => {
    if (!(await allowed(tx))) return { ok: false, error: "unauthorized" };
    const [row] = await tx.update(brandSender).set({ autoPause: null, guardSince: new Date() }).where(and(eq(brandSender.brandId, brandId), eq(brandSender.stream, stream), sql`${brandSender.autoPause}->>'at' = ${seen.toISOString()}`)).returning({ id: brandSender.id });
    return row ? { ok: true } : { ok: false, error: "changed_meanwhile" };
  });
}
