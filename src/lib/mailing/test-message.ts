import { and, eq } from "drizzle-orm";
import { brandSender, type MailStream } from "@/db/schema";
import { db } from "@/lib/db";
import { type ConnectionError, createSmtpTransport, mapConnectionError, withDeadline } from "@/lib/mail-connection";
import { decryptSecret } from "@/lib/secrets";
import { dkimFor } from "@/lib/sending";
import { toSubjectLine } from "@/lib/template";
import { senderPasswordAad } from "./brands";
import { fill, UNSUBSCRIBE } from "./render";

const SEND_MS = 60_000;

/** Sends the made message to the member who wrote it, through the brand's own sender, with example values. */
export async function sendTestMessage(brandId: string, stream: MailStream, to: string, made: { subject: string; html: string; text: string }, values: ReadonlyMap<string, string>): Promise<{ ok: true } | { ok: false; error: string }> {
  const [sender] = await db.select().from(brandSender).where(and(eq(brandSender.brandId, brandId), eq(brandSender.stream, stream)));
  if (!sender) return { ok: false, error: "sender_missing" };
  // The link of a test unsubscribes nobody: it leads to the page's "not valid" text.
  const filled = new Map([...values, [UNSUBSCRIBE, new URL("/u/test", process.env.BETTER_AUTH_URL).toString()]]);
  const [subject, html, text] = [fill(made.subject, filled, "text"), fill(made.html, filled, "html"), fill(made.text, filled, "text")];
  if (subject.tooLarge || html.tooLarge || text.tooLarge) return { ok: false, error: "content_too_large" };
  try {
    const transport = await createSmtpTransport({ host: sender.host, port: sender.port }, { username: sender.username, password: decryptSecret(sender.password, senderPasswordAad(sender.id)) }, await dkimFor({ domainId: sender.domainId, provider: "generic" }));
    try {
      const mail = {
        from: { name: sender.fromName, address: sender.fromEmail },
        to,
        envelope: { from: sender.returnEmail ?? sender.fromEmail, to },
        ...(sender.replyTo && { replyTo: sender.replyTo }),
        subject: toSubjectLine(`[Test] ${subject.out}`),
        html: html.out,
        text: text.out,
      };
      await withDeadline(transport.sendMail(mail), SEND_MS, () => transport.close());
    } finally {
      transport.close();
    }
    return { ok: true };
  } catch (error) {
    // A refusal of the address or the message carries the server's answer; its text may name people, so only the kind goes on.
    const refused = (error as { responseCode?: number }).responseCode;
    const code: ConnectionError | "refused" = refused && refused >= 500 && (error as { code?: string }).code !== "EAUTH" ? "refused" : mapConnectionError(error);
    return { ok: false, error: `smtp_${code}` };
  }
}
