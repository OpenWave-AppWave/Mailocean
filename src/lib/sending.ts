import { randomUUID } from "node:crypto";
import { and, asc, count, eq, gte, inArray, isNull, like, lte, ne, notInArray, or, type SQL, sql } from "drizzle-orm";
import MailComposer from "nodemailer/lib/mail-composer";
import { campaign, campaignContact, campaignMailbox, contact, goneMessage, mailbox, memberMessage, outgoingMail, personalization, sendingDomain, sentMessage, suppression, UNCONFIRMED, unsubscribeLink, user } from "@/db/schema";
import { audienceWhere, getReadiness, getSequence, getSequences, readyLine, valuesFor } from "@/lib/campaigns";
import { addDelay, type ComposedMessage, composeMessage, DEFAULT_UNSUBSCRIBE_TEXT, toDisplayName } from "@/lib/compose-message";
import { blockedSql, coldSql } from "@/lib/contacts";
import { inTalksSql } from "@/lib/deals";
import { normaliseEmail } from "@/lib/contact-import";
import { atMoment, db, type Executor } from "@/lib/db";
import { erasedAmong, keepAway } from "@/lib/erased-address";
import { eachAlone } from "@/lib/each-alone";
import { credentialsOf } from "@/lib/mailbox-credentials";
import type { DnsCheck } from "@/lib/domain-auth";
import { mailboxState, SENDER_REFUSED } from "@/lib/mailbox-state";
import { loadImage } from "@/lib/media";
import { appendToSent, createSmtpTransport, type Credentials, type Dkim, mapConnectionError, withDeadline } from "@/lib/mail-connection";
import type { MailServer } from "@/lib/mail-discovery";
import { decline, erasureAsked } from "@/lib/mailing/subscriptions";
import { decryptSecret } from "@/lib/secrets";
import type { Result } from "@/lib/team";
import { aiLineUsage, pickIndex, renderTemplate } from "@/lib/template";
import { reminderWaits } from "@/lib/reminders";
import { guardAfterBounce, guardAfterSilence, rampedLimit } from "@/lib/send-guard";
import { startOfDay } from "@/lib/time";
import { contactTimeZone, nextWindowOpen } from "@/lib/time-zones";
import { verifyBeforeSend } from "@/lib/verification";
import { unsubscribeToken, verifyUnsubscribeToken } from "@/lib/unsubscribe-token";

// Mailbox limits count the Polish business day, whatever the campaigns' own time zones.
const MAILBOX_DAY_ZONE = "Europe/Warsaw";
const LEASE_MS = 10 * 60 * 1000;
const RETRY_MS = 30 * 60 * 1000;
const MAX_ATTEMPTS = 3;
const SEND_DEADLINE_MS = 60_000;
// Due enrolments looked at per claim; those outside their recipient's window are moved to its opening.
const CLAIM_BATCH = 20;

export type OutgoingMail = {
  smtp: MailServer;
  imap: MailServer;
  /** Where bounces go; the sender's own address when left out. */
  returnTo?: string;
  credentials: Credentials;
  dkim?: Dkim;
  copyToSent: boolean;
  from: { name: string; address: string };
  to: { name: string; address: string };
  message: ComposedMessage;
};
/**
 * bounce: the recipient is refused for good (RCPT TO 5xx).
 * contact: this message to this recipient failed (RCPT TO 4xx, content or size refused at DATA): retried a few times.
 * auth: the mailbox login failed. sender: the server refuses the mailbox as sender (MAIL FROM 5xx).
 * transient: connection problems and temporary refusals of the sender: the mailbox waits and tries later.
 * uncertain: the whole message was handed over and no answer came. It may have been delivered: never send it again.
 */
export type SendOutcome = { ok: true } | { ok: false; kind: "bounce" | "contact" | "auth" | "sender" | "transient" | "uncertain"; code: string; /** The server's own, finer code for a refused recipient, such as 5.1.1. */ status?: string };
export type Sender = (mail: OutgoingMail) => Promise<SendOutcome>;

/**
 * Whether the mail library sends to exactly this address. It reads the text once more, and a stranger may write "From" so
 * that one address becomes two ("a@x.pl,b@y.pl") or another one than was checked against the blocklist and shown. Capitals
 * and the way a domain is written make no other address.
 */
export function isOneRecipient(address: string) {
  const { to } = new MailComposer({ envelope: { from: "", to: [address] }, raw: "" }).compile().getEnvelope();
  return Array.isArray(to) && to.length === 1 && normaliseEmail(to[0]) === normaliseEmail(address);
}

/** Composes the raw message once, sends it through the guarded transport and files a copy in Sent. */
export const smtpSender = async (mail: OutgoingMail, deadlineMs = SEND_DEADLINE_MS): Promise<SendOutcome> => {
  if (!isOneRecipient(mail.to.address)) return { ok: false, kind: "contact", code: "recipient_unclear" };
  const raw = await new MailComposer({
    from: mail.from,
    to: mail.to,
    subject: mail.message.subject,
    text: mail.message.text,
    html: mail.message.html,
    attachments: mail.message.attachments,
    messageId: mail.message.messageId,
    headers: mail.message.headers,
  })
    .compile()
    .build();
  let handedOver = false;
  try {
    const transport = await createSmtpTransport(mail.smtp, mail.credentials, mail.dkim, () => (handedOver = true));
    // Ends the connection itself: closing the transport would let the message go out after we gave up on it.
    const stop = new AbortController();
    try {
      await withDeadline(transport.sendMail({ envelope: { from: mail.returnTo ?? mail.from.address, to: [mail.to.address] }, raw, signal: stop.signal }), deadlineMs, () => stop.abort());
    } finally {
      transport.close();
    }
  } catch (error) {
    const e = error as { code?: string; responseCode?: number; command?: string; response?: string };
    const code = e.responseCode ? `smtp_${e.responseCode}` : mapConnectionError(error);
    if (e.code === "EAUTH" && mapConnectionError(error) === "wrong_password") return { ok: false, kind: "auth", code: "wrong_password" };
    if (e.command === "RCPT TO" && e.responseCode) return { ok: false, kind: e.responseCode >= 500 ? "bounce" : "contact", code, status: /(?<![\d.])5\.\d{1,3}\.\d{1,3}(?![\d.]*\d)/.exec(e.response ?? "")?.[0] };
    // A permanent refusal of the message itself; 4xx at DATA is usually throttling of the sender.
    if ((e.code === "EMESSAGE" || e.command === "DATA") && (e.responseCode ?? 0) >= 500) return { ok: false, kind: "contact", code };
    if (e.command === "MAIL FROM" && (e.responseCode ?? 0) >= 500) return { ok: false, kind: "sender", code };
    return { ok: false, kind: handedOver && !e.responseCode ? "uncertain" : "transient", code };
  }
  if (mail.copyToSent && !(await appendToSent(mail.imap, mail.credentials, raw))) console.warn("send: could not store a copy in Sent");
  return { ok: true };
};

/** Absolute links for the footer and the one-click header; without a public URL nothing may be sent. */
export function unsubscribeLinks(linkId: string | null) {
  const base = process.env.BETTER_AUTH_URL;
  if (!base) throw new Error("BETTER_AUTH_URL is not set: unsubscribe links would not work");
  const token = linkId ? unsubscribeToken(linkId) : "test";
  return { unsubscribeUrl: new URL(`/u/${token}`, base).href, oneClickUrl: new URL(`/api/unsubscribe/${token}`, base).href };
}

/** The link row for the address that receives this mail; reused for every later message to it. */
export async function unsubscribeLinkFor(contactId: string, email: string) {
  await db.insert(unsubscribeLink).values({ contactId, email }).onConflictDoNothing();
  const [row] = await db
    .select({ id: unsubscribeLink.id })
    .from(unsubscribeLink)
    .where(and(eq(unsubscribeLink.contactId, contactId), eq(unsubscribeLink.email, email)));
  return row.id;
}

// ---- Launch, pause, enrolment

/** Starts a ready draft. The unsubscribe text defaults to the member's language. */
export const launchCampaign = (id: string, locale: "pl" | "en") => activate(id, { unsubscribeText: sql`coalesce(${campaign.unsubscribeText}, ${DEFAULT_UNSUBSCRIBE_TEXT[locale]})` }, eq(campaign.status, "draft"));

/** Lets a paused campaign go on, only from the pause the member saw (`seen`): somebody may have stopped it again since. */
export const resumeCampaign = (id: string, seen: Date | null) => activate(id, {}, and(eq(campaign.status, "paused"), atMoment(campaign.pausedAt, seen)));

async function activate(id: string, values: Partial<Record<"unsubscribeText", SQL>>, from: SQL | undefined): Promise<Result> {
  const readiness = await getReadiness(id);
  if (!readiness) return { ok: false, error: "not_found" };
  if (!readiness.ready) return { ok: false, error: "not_ready" };
  const [row] = await db
    .update(campaign)
    .set({
      ...values,
      status: "active",
      pausedAt: null,
      autoPause: null,
      guardSince: sql`case when ${campaign.autoPause} is null then ${campaign.guardSince} else now() end`,
      launchedAt: sql`coalesce(${campaign.launchedAt}, now())`,
      updatedAt: new Date(),
    })
    .where(and(eq(campaign.id, id), from))
    .returning({ id: campaign.id });
  if (!row) return { ok: false, error: "changed_meanwhile" };
  await enrolAudience(id);
  return { ok: true };
}

/** Also a paused one: the newest "stop" counts, so nobody resumes it from what they saw before. */
export async function pauseCampaign(id: string): Promise<Result> {
  const [row] = await db
    .update(campaign)
    .set({ status: "paused", pausedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(campaign.id, id), ne(campaign.status, "draft")))
    .returning({ id: campaign.id });
  return row ? { ok: true } : { ok: false, error: "not_found" };
}

export async function setUnsubscribeText(id: string, text: string | null): Promise<Result> {
  const [row] = await db.update(campaign).set({ unsubscribeText: text, updatedAt: new Date() }).where(eq(campaign.id, id)).returning({ id: campaign.id });
  return row ? { ok: true } : { ok: false, error: "not_found" };
}

/** Adds every sendable audience contact that is not enrolled yet (new list members join running campaigns). */
export async function enrolAudience(campaignId: string) {
  const result = await db.execute(
    sql`insert into ${campaignContact} (campaign_id, contact_id) select ${campaignId}::uuid, "contact"."id" from ${contact} where ${audienceWhere(campaignId)} on conflict do nothing`,
  );
  return result.rowCount ?? 0;
}

// ---- The tick

type MailboxRow = typeof mailbox.$inferSelect;

/** Messages a mailbox sent (or is sending) since local midnight: campaign steps, hand-written replies and tests, also to contacts deleted since. */
export async function usedToday(boxId: string, at: Date) {
  const since = startOfDay(MAILBOX_DAY_ZONE, at);
  const [campaigns, byHand, gone] = await Promise.all([
    db.$count(sentMessage, and(eq(sentMessage.mailboxId, boxId), inArray(sentMessage.status, ["sending", "sent"]), gte(sentMessage.sentAt, since))),
    // One without an answer from the server may have gone out.
    db.$count(memberMessage, and(eq(memberMessage.mailboxId, boxId), or(inArray(memberMessage.status, ["sending", "sent"]), like(memberMessage.error, "uncertain%")), gte(memberMessage.sentAt, since))),
    db.$count(goneMessage, and(eq(goneMessage.mailboxId, boxId), gte(goneMessage.sentAt, since))),
  ]);
  return campaigns + byHand + gone;
}

/**
 * A message to no contact (a member's test, the warm-up's check of its own address) takes its place in the mailbox's day.
 * No address is kept with it, and it does not begin the ramp of new mailboxes (`firstSends`).
 */
export const countOutside = (mailboxId: string, messageId: string) => db.insert(goneMessage).values({ messageId, emailHash: "", mailboxId, sentAt: new Date() });
/** The server refused it, so it was not sent. */
export const uncount = (messageId: string) => db.delete(goneMessage).where(eq(goneMessage.messageId, messageId));

export async function dkimFor(box: { domainId: string; provider: string }): Promise<Dkim | undefined> {
  // Microsoft 365 signs with the domain's own selector1/selector2 keys; a second signature from us would not help.
  if (box.provider === "microsoft") return undefined;
  const [domain] = await db.select().from(sendingDomain).where(eq(sendingDomain.id, box.domainId));
  if ((domain?.dnsCheck as DnsCheck | null)?.dkim.status !== "ok") return undefined;
  return { domainName: domain.name, keySelector: domain.dkimSelector, privateKey: decryptSecret(domain.dkimPrivateKey, `domain:${domain.id}:dkim`) };
}

/** Renders one step for one recipient exactly as the preview does (same seeds). */
async function renderStep(campaignId: string, person: typeof contact.$inferSelect, senderName: string, stepIndex: number, variantIndex?: number) {
  const steps = await getSequence(campaignId);
  const step = steps[stepIndex];
  if (!step || step.variants.length === 0) return null;
  const variant = step.variants[variantIndex ?? pickIndex(`${person.id}:${step.id}`, step.variants.length)];
  if (!variant) return null;
  const line = await readyLine(campaignId, person.id);
  const values = valuesFor(person, senderName, line);
  const seed = `${person.id}:${step.id}:${variant.id}`;
  return {
    step,
    variant,
    hasLine: line !== null,
    hasNext: stepIndex + 1 < steps.length,
    nextDelay: steps[stepIndex + 1]?.delayDays ?? 0,
    subject: renderTemplate(variant.subject, values, `${seed}:subject`).text,
    body: renderTemplate(variant.body, values, `${seed}:body`).text,
    // Memes never go into the first message, whatever an older row says.
    image: stepIndex > 0 && variant.imageId ? await loadImage(variant.imageId) : null,
  };
}

/**
 * One scheduling pass: enrols new audience members, then lets every mailbox with capacity send at most one
 * due message (follow-ups first) from an active campaign whose sending window is open. Mailboxes go one at a
 * time; a failing mailbox is logged by id and skipped. `now` only matters in tests: real runs read the clock.
 */
export async function runSendTick(sender: Sender = smtpSender, now?: Date, signal?: AbortSignal) {
  const clock = () => (now ? new Date(Math.max(now.getTime(), Date.now())) : new Date());
  const summary = { sent: 0, bounced: 0, failed: 0, stopped: 0 };
  const active = await db.select().from(campaign).where(eq(campaign.status, "active"));
  await eachAlone("send: campaign audience", active, (c) => enrolAudience(c.id), signal);

  // Remaining first messages per campaign today, in each campaign's time zone; spent as contacts start.
  const budget = new Map<string, number>();
  for (const c of active) {
    const [{ started }] = await db
      .select({ started: count() })
      .from(sentMessage)
      .where(and(eq(sentMessage.campaignId, c.id), eq(sentMessage.stepIndex, 0), inArray(sentMessage.status, ["sending", "sent"]), gte(sentMessage.sentAt, startOfDay(c.timeZone, clock()))));
    budget.set(c.id, c.dailyNewLimit - started);
  }

  if (active.length === 0) return summary;
  // Campaigns with {{aiLine}}: contacts wait for their line, or (fallbacks everywhere) for it to be settled.
  const gates: LineGates = { ready: [], settled: [] };
  const sequences = await getSequences(active.map((c) => c.id));
  for (const c of active) {
    const usage = aiLineUsage((sequences.get(c.id) ?? []).flatMap((s) => s.variants.flatMap((v) => [v.subject, v.body])));
    if (usage === "required") gates.ready.push(c.id);
    else if (usage === "fallback") gates.settled.push(c.id);
  }
  // Only mailboxes of active campaigns that are free to send now; the reservation re-checks all of it.
  const boxes = await db
    .selectDistinct({ id: mailbox.id })
    .from(mailbox)
    .innerJoin(campaignMailbox, eq(campaignMailbox.mailboxId, mailbox.id))
    .where(
      and(
        inArray(
          campaignMailbox.campaignId,
          active.map((c) => c.id),
        ),
        eq(mailbox.paused, false),
        eq(mailbox.status, "ok"),
        or(isNull(mailbox.nextSendAt), lte(mailbox.nextSendAt, clock())),
      ),
    );
  for (const { id } of boxes) {
    if (signal?.aborted) break;
    try {
      const outcome = await sendFromMailbox(id, active, budget, gates, sender, clock);
      if (outcome) summary[outcome]++;
    } catch (error) {
      // Ids and error names only: query errors can carry message bodies and addresses.
      console.error(`send: mailbox ${id} failed (${error instanceof Error ? error.name : "unknown"})`);
    }
  }
  return summary;
}

type CampaignRow = typeof campaign.$inferSelect;

type LineGates = { ready: string[]; settled: string[] };

async function sendFromMailbox(boxId: string, open: CampaignRow[], budget: Map<string, number>, gates: LineGates, sender: Sender, clock: () => Date) {
  const at = clock();
  // Reserve the mailbox: only one runner may use it until its gap has passed.
  const previous = await db.select({ nextSendAt: mailbox.nextSendAt }).from(mailbox).where(eq(mailbox.id, boxId));
  const [box] = await db
    .update(mailbox)
    .set({ nextSendAt: new Date(at.getTime() + LEASE_MS) })
    .where(and(eq(mailbox.id, boxId), eq(mailbox.paused, false), eq(mailbox.status, "ok"), or(isNull(mailbox.nextSendAt), lte(mailbox.nextSendAt, at))))
    .returning();
  if (!box) return null;
  const release = () => db.update(mailbox).set({ nextSendAt: previous[0]?.nextSendAt ?? null }).where(eq(mailbox.id, boxId));
  if ((await usedToday(boxId, at)) >= (await rampedLimit(box, at)).limit) {
    await release();
    return null;
  }

  const withBudget = open.filter((c) => (budget.get(c.id) ?? 0) > 0).map((c) => c.id);
  const claimed = await claimNext(box, open, withBudget, gates, at);
  if (!claimed) {
    await release();
    return null;
  }
  const { enrolment, messageRowId } = claimed;
  if (enrolment.nextStep === 0) budget.set(enrolment.campaignId, (budget.get(enrolment.campaignId) ?? 0) - 1);
  const c = open.find((x) => x.id === enrolment.campaignId) as CampaignRow;
  const finishRow = (values: Partial<typeof sentMessage.$inferInsert>) => db.update(sentMessage).set(values).where(eq(sentMessage.id, messageRowId));
  const stop = async (reason: (typeof campaignContact.$inferSelect)["stopReason"]) => {
    await db.delete(sentMessage).where(eq(sentMessage.id, messageRowId));
    await db.update(campaignContact).set({ status: "stopped", stopReason: reason }).where(eq(campaignContact.id, enrolment.id));
    await release();
    return "stopped" as const;
  };

  // Until the SMTP call, every failure undoes the reservation, so the step is retried and never counted as sent.
  const undo = async () => {
    await db.delete(sentMessage).where(eq(sentMessage.id, messageRowId));
    // A new contact may go to another mailbox: the failure may be this mailbox's (keys, DKIM).
    await db.update(campaignContact).set({ nextSendAt: at, ...(enrolment.nextStep === 0 && { mailboxId: null }) }).where(eq(campaignContact.id, enrolment.id));
    await release();
  };
  let prepared: Awaited<ReturnType<typeof prepare>>;
  try {
    prepared = await prepare();
  } catch (error) {
    await undo();
    throw error;
  }
  if (typeof prepared === "string" || prepared === null) return prepared;
  const { person, rendered, message, outgoing } = prepared;

  let outcome: SendOutcome;
  try {
    outcome = await sender(outgoing);
  } catch (error) {
    // smtpSender reports SMTP failures as outcomes; a throw means nothing was handed to the server.
    await undo();
    throw error;
  }
  const done = clock();
  // The minimum gap plus a random 0-50 %, so the rhythm does not look automated.
  const nextFree = new Date(done.getTime() + box.minIntervalMinutes * 60_000 * (1 + Math.random() * 0.5));
  return settle(outcome, done, nextFree);

  async function prepare() {
  const [person] = await db.select({ person: contact, blocked: blockedSql, inTalks: inTalksSql }).from(contact).where(eq(contact.id, enrolment.contactId));
  if (!person) return stop("invalid");
  if (person.blocked || (await erasedAmong([person.person.email])).size) return stop("blocked");
  if (person.inTalks) return stop("crm");
  if (person.person.emailStatus !== "valid") return stop("invalid");
  // Before the first message the address is checked with the verification service (when one is set up).
  if (enrolment.nextStep === 0 && !(await verifyBeforeSend(person.person))) return stop("invalid");
  const rendered = await renderStep(c.id, person.person, box.displayName, enrolment.nextStep);
  // The line was regenerated between the claim and now: wait for the new one instead of sending a gap.
  if (rendered && !rendered.hasLine && gates.ready.includes(c.id)) {
    await undo();
    return null;
  }
  if (!rendered) {
    await db.delete(sentMessage).where(eq(sentMessage.id, messageRowId));
    await db.update(campaignContact).set({ status: "finished" }).where(eq(campaignContact.id, enrolment.id));
    await release();
    return null;
  }
  const message = composeMessage({
    senderDomain: box.email.split("@")[1],
    subject: rendered.subject,
    body: rendered.body,
    signature: box.signature,
    unsubscribeText: c.unsubscribeText ?? DEFAULT_UNSUBSCRIBE_TEXT.pl,
    ...unsubscribeLinks(await unsubscribeLinkFor(person.person.id, person.person.email)),
    thread: enrolment.threadMessageId && enrolment.threadSubject ? { messageId: enrolment.threadMessageId, subject: enrolment.threadSubject } : null,
    image: rendered.image,
  });
  const name = [person.person.firstName, person.person.lastName].filter(Boolean).join(" ");
  const outgoing: OutgoingMail = {
    smtp: { host: box.smtpHost, port: box.smtpPort },
    imap: { host: box.imapHost, port: box.imapPort },
    credentials: await credentialsOf(box).catch(async (error: unknown) => {
      // A Microsoft sign-in that expired: stop using the mailbox until a member reconnects it (the step is undone).
      if (mapConnectionError(error) === "oauth_expired") {
        await db.update(mailbox).set({ ...mailboxState("auth_failed", "smtp_oauth_expired"), nextSendAt: null }).where(eq(mailbox.id, box.id));
      }
      throw error;
    }),
    dkim: await dkimFor(box),
    copyToSent: box.provider === "generic",
    from: { name: toDisplayName(box.displayName), address: box.email },
    to: { name: toDisplayName(name), address: person.person.email },
    message,
  };
  if ((await erasedAmong([person.person.email])).size) {
    await undo();
    return null;
  }
  // Last step before SMTP: once the row holds the real Message-ID, a crash counts the step as possibly sent. The checks
  // above waited for other servers: whoever unsubscribed, was blocked, erased or stopped since gets nothing, and neither
  // does anybody when the campaign or the mailbox was paused.
  const [still] = await db
    .update(sentMessage)
    .set({ stepId: rendered.step.id, variantId: rendered.variant.id, messageId: message.messageId, inReplyTo: message.inReplyTo, subject: message.subject, body: message.text, toEmail: person.person.email })
    .where(
      and(
        eq(sentMessage.id, messageRowId),
        sql`exists (select 1 from ${campaignContact} cc join ${contact} on "contact"."id" = cc.contact_id join ${campaign} c on c.id = cc.campaign_id and c.status = 'active' join ${mailbox} m on m.id = ${box.id} and not m.paused where cc.id = ${enrolment.id} and cc.status = 'active' and "contact"."email" = ${person.person.email} and not ${blockedSql} and ${coldSql} and not ${erasureAsked})`,
      ),
    )
    .returning({ id: sentMessage.id });
  if (!still) {
    await undo();
    return null;
  }
  return { person, rendered, message, outgoing };
  }

  async function settle(outcome: SendOutcome, done: Date, nextFree: Date) {
  // At most once: a message that may have arrived counts as sent, and the sequence goes on from it.
  if (outcome.ok || outcome.kind === "uncertain") {
    await finishRow({ status: "sent", sentAt: done, error: outcome.ok ? null : UNCONFIRMED });
    await db
      .update(campaignContact)
      .set({
        nextStep: enrolment.nextStep + 1,
        lastSentAt: done,
        attempts: 0,
        threadMessageId: enrolment.threadMessageId ?? message.messageId,
        threadSubject: enrolment.threadSubject ?? message.subject,
        ...(rendered.hasNext ? { nextSendAt: addDelay(done, rendered.nextDelay, c.businessDays, c.timeZone) } : { status: "finished" as const }),
      })
      .where(eq(campaignContact.id, enrolment.id));
    // A server that never answers must not use up the whole audience: the mailbox waits like after any lost connection.
    await db.update(mailbox).set({ nextSendAt: outcome.ok ? nextFree : new Date(done.getTime() + RETRY_MS) }).where(eq(mailbox.id, box.id));
    if (!outcome.ok) await guardAfterSilence(box.id);
    return "sent" as const;
  }

  await finishRow({ status: "failed", error: outcome.code, sentAt: done });
  if (outcome.kind === "bounce") {
    await db.update(contact).set({ emailStatus: "invalid", updatedAt: done }).where(and(eq(contact.id, person.person.id), eq(contact.email, person.person.email)));
    await db.update(campaignContact).set({ status: "stopped", stopReason: "bounced" }).where(eq(campaignContact.id, enrolment.id));
    await db.update(mailbox).set({ nextSendAt: nextFree }).where(eq(mailbox.id, box.id));
    await guardAfterBounce({ mailboxId: box.id, campaignId: c.id });
    return "bounced" as const;
  }
  if (outcome.kind === "contact") {
    const attempts = enrolment.attempts + 1;
    await db
      .update(campaignContact)
      .set(attempts >= MAX_ATTEMPTS ? { attempts, status: "stopped", stopReason: "failed" } : { attempts, nextSendAt: new Date(done.getTime() + RETRY_MS) })
      .where(eq(campaignContact.id, enrolment.id));
    await db.update(mailbox).set({ nextSendAt: nextFree }).where(eq(mailbox.id, box.id));
    // A message refused for good (5xx) counts as a hard bounce for the limits.
    if (outcome.code.startsWith("smtp_5")) await guardAfterBounce({ mailboxId: box.id, campaignId: c.id });
    return "failed" as const;
  }
  // Not this contact's fault: give the contact back (a new contact may go to another mailbox).
  await db
    .update(campaignContact)
    .set({ nextSendAt: done, ...(enrolment.nextStep === 0 && { mailboxId: null }) })
    .where(eq(campaignContact.id, enrolment.id));
  if (outcome.kind === "transient") {
    // A blip or a temporary refusal: the mailbox stays usable and simply waits.
    await db.update(mailbox).set({ nextSendAt: new Date(done.getTime() + RETRY_MS) }).where(eq(mailbox.id, box.id));
    return "failed" as const;
  }
  // Login failed or the server refuses this mailbox as sender: it needs a person's attention.
  await db
    .update(mailbox)
    .set({ ...(outcome.kind === "auth" ? mailboxState("auth_failed", "smtp_wrong_password") : mailboxState("connection_failed", SENDER_REFUSED)), nextSendAt: null })
    .where(eq(mailbox.id, box.id));
  return "failed" as const;
  }
}

/**
 * Claims the oldest due enrolment for the mailbox and reserves its step with a "sending" row, in one
 * transaction. The unique index on (enrolment, step) for rows that did not fail makes a second claim of the
 * same step impossible, even across processes. A "sending" row left by a crash is retried when the message
 * was never composed, and taken as sent otherwise: a missing follow-up is better than a duplicate.
 */
/** Contacts of gated campaigns are claimable once their line is ready (or, with fallbacks, settled). */
function lineGate(gates: LineGates) {
  const line = (statuses: ReturnType<typeof sql>) =>
    sql`exists (select 1 from ${personalization} p where p.campaign_id = "campaign_contact"."campaign_id" and p.contact_id = "campaign_contact"."contact_id" and p.status in ${statuses})`;
  return and(
    gates.ready.length ? or(notInArray(campaignContact.campaignId, gates.ready), line(sql`('ready')`)) : undefined,
    gates.settled.length ? or(notInArray(campaignContact.campaignId, gates.settled), line(sql`('ready', 'failed')`)) : undefined,
  );
}

async function claimNext(box: MailboxRow, open: CampaignRow[], withBudget: string[], gates: LineGates, at: Date) {
  const openIds = open.map((c) => c.id);
  for (let tries = 0; tries < 3; tries++) {
    const claimed = await db.transaction(async (tx) => {
      const rows = await tx
        .select({ cc: campaignContact, fields: contact.customFields })
        .from(campaignContact)
        .innerJoin(campaignMailbox, and(eq(campaignMailbox.campaignId, campaignContact.campaignId), eq(campaignMailbox.mailboxId, box.id)))
        .innerJoin(contact, eq(contact.id, campaignContact.contactId))
        // Re-checked here: the guard may have paused a campaign earlier in this tick.
        .innerJoin(campaign, and(eq(campaign.id, campaignContact.campaignId), eq(campaign.status, "active")))
        .where(
          and(
            eq(campaignContact.status, "active"),
            lte(campaignContact.nextSendAt, at),
            inArray(campaignContact.campaignId, openIds),
            // Also what a mailbox began that the campaign no longer uses.
            or(
              eq(campaignContact.mailboxId, box.id),
              isNull(campaignContact.mailboxId),
              sql`not exists (select 1 from ${campaignMailbox} m where m.campaign_id = "campaign_contact"."campaign_id" and m.mailbox_id = "campaign_contact"."mailbox_id")`,
            ),
            withBudget.length ? or(sql`${campaignContact.nextStep} > 0`, inArray(campaignContact.campaignId, withBudget)) : sql`${campaignContact.nextStep} > 0`,
            lineGate(gates),
            sql`not ${erasureAsked}`,
            coldSql,
            sql`not ${reminderWaits(at)}`,
          ),
        )
        .orderBy(sql`${campaignContact.nextStep} = 0`, asc(campaignContact.nextSendAt))
        .limit(CLAIM_BATCH)
        .for("update", { of: campaignContact, skipLocked: true });
      // The campaign window counts in the recipient's time zone (the campaign's when unknown). A contact outside it
      // waits until it opens, so it never blocks the ones behind it.
      let cc: (typeof rows)[number]["cc"] | undefined;
      for (const row of rows) {
        const c = open.find((x) => x.id === row.cc.campaignId) as CampaignRow;
        const opens = nextWindowOpen(c, contactTimeZone(row.fields)?.zone ?? c.timeZone, at);
        if (opens.getTime() <= at.getTime()) {
          cc = row.cc;
          break;
        }
        await tx.update(campaignContact).set({ nextSendAt: opens }).where(eq(campaignContact.id, row.cc.id));
      }
      if (!cc) return null;
      const [reserved] = await tx
        .insert(sentMessage)
        .values({
          campaignContactId: cc.id,
          campaignId: cc.campaignId,
          contactId: cc.contactId,
          mailboxId: box.id,
          stepIndex: cc.nextStep,
          messageId: `<pending-${randomUUID()}@mailocean>`,
          subject: "",
          body: "",
          status: "sending",
          sentAt: at,
        })
        .onConflictDoNothing()
        .returning({ id: sentMessage.id });
      if (!reserved) {
        // A reservation left by a crash. Still pending: the message was never composed, so retry the step.
        // Composed: it may have gone out, and a missing follow-up is better than a duplicate.
        const stale = and(eq(sentMessage.campaignContactId, cc.id), eq(sentMessage.stepIndex, cc.nextStep), eq(sentMessage.status, "sending"));
        const deleted = await tx.delete(sentMessage).where(and(stale, sql`${sentMessage.messageId} like '<pending-%'`)).returning({ id: sentMessage.id });
        if (deleted.length === 0) {
          await tx.update(sentMessage).set({ status: "sent", error: UNCONFIRMED }).where(stale);
          const [kept] = await tx
            .select({ messageId: sentMessage.messageId, subject: sentMessage.subject })
            .from(sentMessage)
            .where(and(eq(sentMessage.campaignContactId, cc.id), eq(sentMessage.stepIndex, cc.nextStep), eq(sentMessage.status, "sent")));
          const c = open.find((x) => x.id === cc.campaignId) as CampaignRow;
          const next = (await getSequence(cc.campaignId, tx))[cc.nextStep + 1];
          await tx
            .update(campaignContact)
            .set({
              nextStep: cc.nextStep + 1,
              lastSentAt: at,
              attempts: 0,
              threadMessageId: cc.threadMessageId ?? kept?.messageId,
              threadSubject: cc.threadSubject ?? kept?.subject,
              ...(next ? { nextSendAt: addDelay(at, next.delayDays, c.businessDays, c.timeZone) } : { status: "finished" as const }),
            })
            .where(eq(campaignContact.id, cc.id));
        }
        return "retry" as const;
      }
      await tx
        .update(campaignContact)
        .set({ mailboxId: box.id, nextSendAt: new Date(at.getTime() + LEASE_MS) })
        .where(eq(campaignContact.id, cc.id));
      return { enrolment: { ...cc, mailboxId: box.id }, messageRowId: reserved.id };
    });
    if (claimed !== "retry") return claimed;
  }
  return null;
}

// ---- Test send

/** Sends one rendered step to a member's own address, marked [TEST], without recording a campaign send. */
export async function sendTest(
  input: { campaignId: string; contactId: string; mailboxId: string; stepIndex: number; variantIndex: number; to: string },
  sender: Sender = smtpSender,
): Promise<Result> {
  const [box] = await db
    .select({ box: mailbox })
    .from(mailbox)
    .innerJoin(campaignMailbox, and(eq(campaignMailbox.mailboxId, mailbox.id), eq(campaignMailbox.campaignId, input.campaignId)))
    .where(eq(mailbox.id, input.mailboxId));
  const [c] = await db.select().from(campaign).where(eq(campaign.id, input.campaignId));
  const [person] = await db.select().from(contact).where(and(eq(contact.id, input.contactId), audienceWhere(input.campaignId)));
  if (!box || !c || !person) return { ok: false, error: "not_found" };
  // Tests come out of the same mailbox reputation: only from working mailboxes, within their daily limit.
  if (box.box.paused || box.box.status !== "ok") return { ok: false, error: "mailbox_unavailable" };
  if ((await usedToday(box.box.id, new Date())) >= (await rampedLimit(box.box, new Date())).limit) return { ok: false, error: "mailbox_unavailable" };
  const rendered = await renderStep(c.id, person, box.box.displayName, input.stepIndex, input.variantIndex);
  if (!rendered) return { ok: false, error: "not_found" };
  const message = composeMessage({
    senderDomain: box.box.email.split("@")[1],
    subject: `[TEST] ${rendered.subject || "Re: …"}`,
    body: rendered.body,
    signature: box.box.signature,
    unsubscribeText: c.unsubscribeText ?? DEFAULT_UNSUBSCRIBE_TEXT.pl,
    ...unsubscribeLinks(null),
    thread: null,
    image: rendered.image,
  });
  const [credentials, dkim] = [await credentialsOf(box.box), await dkimFor(box.box)];
  await countOutside(box.box.id, message.messageId);
  const outcome = await sender({
    smtp: { host: box.box.smtpHost, port: box.box.smtpPort },
    imap: { host: box.box.imapHost, port: box.box.imapPort },
    credentials,
    dkim,
    copyToSent: false,
    from: { name: toDisplayName(box.box.displayName), address: box.box.email },
    to: { name: "", address: input.to },
    message,
  });
  if (!outcome.ok && outcome.kind !== "uncertain") await uncount(message.messageId);
  return outcome.ok ? { ok: true } : { ok: false, error: `send_${outcome.kind === "uncertain" ? "transient" : outcome.kind}` };
}

// ---- Unsubscribe

const mask = (email: string) => {
  const [local, domain] = email.split("@");
  return `${local.slice(0, 1)}${"*".repeat(Math.max(1, Math.min(local.length - 1, 6)))}@${domain}`;
};

async function linkTarget(token: string, on: Executor = db, lock = false) {
  const id = verifyUnsubscribeToken(token);
  if (!id) return null;
  const query = on.select({ contactId: unsubscribeLink.contactId, email: unsubscribeLink.email, emailHash: unsubscribeLink.emailHash }).from(unsubscribeLink).where(eq(unsubscribeLink.id, id));
  const [row] = await (lock ? query.for("update") : query);
  return row ?? { contactId: null, email: null, emailHash: null };
}

/** Masked address for the confirmation page (null when the person was erased); null for links we did not make. */
export async function describeUnsubscribe(token: string) {
  const row = await linkTarget(token);
  return row && { email: row.email && mask(row.email) };
}

/**
 * Blocks the address that received the mail, stops every running sequence of the contact and ends their newsletters. Repeating it is harmless, and
 * the answer is the same for every link we made, also when the person was erased since. `mailId`: the newsletter message
 * whose link it was, for its results.
 */
export async function unsubscribe(token: string, mailId?: string | null): Promise<Result> {
  return db.transaction(async (tx): Promise<Result> => {
    // The contact first, like everything that changes what follows from its answers; the link is read again then, because an
    // erasure at the same moment takes the address away and leaves its hash.
    const found = await linkTarget(token, tx);
    const [person] = found?.contactId ? await tx.select({ email: contact.email }).from(contact).where(eq(contact.id, found.contactId)).for("no key update") : [];
    const row = await linkTarget(token, tx, true);
    if (!row) return { ok: false, error: "invalid_link" };
    // Whoever has this address again by now gets nothing either: every sender asks `erasedAmong` first.
    if (row.emailHash) await keepAway([{ hash: row.emailHash, unsubscribed: true }], tx);
    if (!row.contactId || !row.email || !person) return { ok: true };
    await tx
      .update(campaignContact)
      .set({ status: "stopped", stopReason: "unsubscribed" })
      .where(and(eq(campaignContact.contactId, row.contactId), eq(campaignContact.status, "active")));
    await decline(tx, { contactIds: [row.contactId], emails: [normaliseEmail(row.email)] });
    const [letter] = mailId
      ? await tx.update(outgoingMail).set({ unsubscribedAt: sql`coalesce(${outgoingMail.unsubscribedAt}, now())` }).where(and(eq(outgoingMail.id, mailId), eq(outgoingMail.contactId, row.contactId), eq(outgoingMail.kind, "newsletter"))).returning({ id: outgoingMail.id })
      : [];
    // Also the address they have now. Their own wish takes over whatever entry was there: it must outlive a change of a
    // reply's category, and a member lifting a block of their own must see that the person asked for it.
    await tx
      .insert(suppression)
      .values([...new Set([normaliseEmail(row.email), person.email])].sort().map((value) => ({ kind: "email" as const, value, newsletter: letter !== undefined })))
      .onConflictDoUpdate({ target: [suppression.kind, suppression.value], set: { replyId: null, createdById: null, originKind: null, originId: null, originName: null, createdAt: sql`case when num_nonnulls(${suppression.replyId}, ${suppression.createdById}, ${suppression.originKind}) = 0 then ${suppression.createdAt} else now() end` } });
    return { ok: true };
  });
}

// ---- Reporting

export async function campaignStats(campaignId: string, now = new Date()) {
  const [c] = await db.select({ timeZone: campaign.timeZone }).from(campaign).where(eq(campaign.id, campaignId));
  const enrolments = await db
    .select({ status: campaignContact.status, reason: campaignContact.stopReason, total: count() })
    .from(campaignContact)
    .where(eq(campaignContact.campaignId, campaignId))
    .groupBy(campaignContact.status, campaignContact.stopReason);
  const [{ sent }] = await db.select({ sent: count() }).from(sentMessage).where(and(eq(sentMessage.campaignId, campaignId), eq(sentMessage.status, "sent")));
  const [{ today }] = await db
    .select({ today: count() })
    .from(sentMessage)
    .where(and(eq(sentMessage.campaignId, campaignId), eq(sentMessage.status, "sent"), gte(sentMessage.sentAt, startOfDay(c?.timeZone ?? MAILBOX_DAY_ZONE, now))));
  const by = (status: string) => enrolments.filter((e) => e.status === status).reduce((sum, e) => sum + e.total, 0);
  return {
    enrolled: enrolments.reduce((sum, e) => sum + e.total, 0),
    active: by("active"),
    finished: by("finished"),
    stopped: Object.fromEntries(enrolments.filter((e) => e.status === "stopped").map((e) => [e.reason ?? "failed", e.total])),
    sent,
    today,
  };
}

/** Messages sent (or attempted) to a contact, newest first: campaign steps and hand-written replies. */
export async function contactHistory(contactId: string) {
  const [steps, handWritten] = await Promise.all([
    db
      .select({
        id: sentMessage.id,
        campaign: campaign.name,
        stepIndex: sentMessage.stepIndex,
        subject: sentMessage.subject,
        body: sentMessage.body,
        status: sentMessage.status,
        error: sentMessage.error,
        sentAt: sentMessage.sentAt,
        mailbox: mailbox.email,
      })
      .from(sentMessage)
      .innerJoin(campaign, eq(campaign.id, sentMessage.campaignId))
      .leftJoin(mailbox, eq(mailbox.id, sentMessage.mailboxId))
      .where(and(eq(sentMessage.contactId, contactId), inArray(sentMessage.status, ["sent", "failed"]))),
    db
      .select({
        id: memberMessage.id,
        subject: memberMessage.subject,
        body: memberMessage.body,
        status: memberMessage.status,
        error: memberMessage.error,
        sentAt: memberMessage.sentAt,
        mailbox: mailbox.email,
        sentBy: user.name,
      })
      .from(memberMessage)
      .leftJoin(mailbox, eq(mailbox.id, memberMessage.mailboxId))
      .leftJoin(user, eq(user.id, memberMessage.sentById))
      .where(and(eq(memberMessage.contactId, contactId), inArray(memberMessage.status, ["sent", "failed"]))),
  ]);
  return [
    ...steps.map((m) => ({ ...m, sentBy: null as string | null })),
    ...handWritten.map((m) => ({ ...m, campaign: null as string | null, stepIndex: null as number | null, sentBy: m.sentBy ?? "—" })),
  ].sort((a, b) => b.sentAt.getTime() - a.sentAt.getTime());
}

/** Successful sends per mailbox since local midnight in Warsaw, hand-written replies included. */
export async function sentTodayByMailbox(now = new Date()) {
  const since = startOfDay(MAILBOX_DAY_ZONE, now);
  const rows = await Promise.all([
    db
      .select({ mailboxId: sentMessage.mailboxId, total: count() })
      .from(sentMessage)
      .where(and(eq(sentMessage.status, "sent"), gte(sentMessage.sentAt, since)))
      .groupBy(sentMessage.mailboxId),
    db
      .select({ mailboxId: memberMessage.mailboxId, total: count() })
      .from(memberMessage)
      .where(and(eq(memberMessage.status, "sent"), gte(memberMessage.sentAt, since)))
      .groupBy(memberMessage.mailboxId),
    db.select({ mailboxId: goneMessage.mailboxId, total: count() }).from(goneMessage).where(gte(goneMessage.sentAt, since)).groupBy(goneMessage.mailboxId),
  ]);
  const totals = new Map<string | null, number>();
  for (const r of rows.flat()) totals.set(r.mailboxId, (totals.get(r.mailboxId) ?? 0) + r.total);
  return totals;
}
