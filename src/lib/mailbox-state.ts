import { sql } from "drizzle-orm";
import { mailbox } from "@/db/schema";

/** The server takes the login but not the sender: only a send can tell whether that is over, a test cannot. */
export const SENDER_REFUSED = "smtp_sender_refused";

/** In place of the spam folder's UIDVALIDITY: it was read before and is not there any more. Should it come back, it is read anew. */
export const JUNK_GONE = "gone";

/** What a test or a sign-in found out about a mailbox, for `update(mailbox).set`. Keeps from when to when it did not work. */
export function mailboxState(status: (typeof mailbox.$inferSelect)["status"], statusDetail: string | null) {
  const now = new Date();
  const at = sql`${sql.param(now, mailbox.checkedAt)}::timestamp`;
  return {
    status,
    statusDetail,
    checkedAt: now,
    ...(status === "ok"
      ? { upSince: sql`case when ${mailbox.status} <> 'ok' then ${at} else ${mailbox.upSince} end` }
      : { downSince: sql`case when ${mailbox.status} = 'ok' or ${mailbox.downSince} is null then ${at} else ${mailbox.downSince} end` }),
  };
}
