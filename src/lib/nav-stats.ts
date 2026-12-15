import { sql } from "drizzle-orm";
import { mailbox, sentMessage } from "@/db/schema";
import { db } from "@/lib/db";
import { rampFor } from "@/lib/send-guard";
import { sentTodayByMailbox } from "@/lib/sending";

type MeterBox = { id: string; paused: boolean; status: string; autoPaused: boolean; dailyLimit: number; warmupStartedAt: Date | null; firstSend: Date | null };
export type SendingMeter = { sent: number; limit: number; working: number; autoPaused: number; broken: number };

/**
 * Today's mail from working mailboxes (not paused, status ok) against the sum of their ramped limits, plus the
 * mailboxes that stopped on their own: paused by the sending guard, or broken (not paused, status not ok).
 */
export function sendingMeter(boxes: MeterBox[], sentToday: Map<string | null, number>, now: Date): SendingMeter {
  const meter = { sent: 0, limit: 0, working: 0, autoPaused: 0, broken: 0 };
  for (const box of boxes) {
    if (box.paused) meter.autoPaused += box.autoPaused ? 1 : 0;
    else if (box.status !== "ok") meter.broken += 1;
    else {
      meter.working += 1;
      meter.sent += sentToday.get(box.id) ?? 0;
      meter.limit += rampFor(box, box.firstSend, now).limit;
    }
  }
  return meter;
}

/** The sidebar's sending meter in one pass over the mailboxes (first sends come from the mailbox index). */
export async function navStats(now = new Date()) {
  const [boxes, sentToday] = await Promise.all([
    db
      .select({
        id: mailbox.id,
        paused: mailbox.paused,
        status: mailbox.status,
        autoPaused: sql<boolean>`${mailbox.autoPause} is not null`,
        dailyLimit: mailbox.dailyLimit,
        warmupStartedAt: mailbox.warmupStartedAt,
        firstSend: sql<Date | null>`(select min(s.sent_at) from sent_message s where s.mailbox_id = "mailbox"."id")`.mapWith(sentMessage.sentAt),
      })
      .from(mailbox),
    sentTodayByMailbox(now),
  ]);
  return sendingMeter(boxes, sentToday, now);
}
