import { execFileSync } from "node:child_process";
import type { Page } from "@playwright/test";
import { ImapFlow } from "imapflow";
import nodemailer, { type SendMailOptions } from "nodemailer";
import { expect } from "./fixtures";

// Helpers for mail e2e against GreenMail (compose.dev.yaml): IMAPS and SMTP on the loopback, self-signed.

export const compose = (...args: string[]) => execFileSync("docker", ["compose", ...args], { encoding: "utf8" });
export const sendTick = () => JSON.parse(compose("exec", "-T", "web", "node", "cli.mjs", "send-tick").trim().split("\n").at(-1) ?? "{}");
export const sql = (statement: string) => compose("exec", "-T", "db", "psql", "-U", "mailocean", "-d", "mailocean", "-c", statement);

/** One message a tick and mailbox, and a tick of another test may hold the mailbox: ticks until each of them has got one. */
export const firstMessages = (sender: string, recipients: string[]) =>
  expect
    .poll(
      async () => {
        sql(`update mailbox set next_send_at = null where email = '${sender}'`);
        sendTick();
        return Promise.all(recipients.map(async (address) => (await inbox(address)).length));
      },
      { timeout: 45_000 },
    )
    .toEqual(recipients.map(() => 1));

/** Messages GreenMail delivered to an address (GreenMail creates the account with password = address). */
export async function inbox(address: string) {
  // GreenMail's self-signed test certificate on the loopback; never used outside e2e.
  const client = new ImapFlow({ host: "127.0.0.1", port: 3993, secure: true, tls: { rejectUnauthorized: false }, auth: { user: address, pass: address }, logger: false });
  try {
    await client.connect();
  } catch (error) {
    // The account begins with its first message, which a tick of another test may be sending right now.
    if ((error as { authenticationFailed?: boolean }).authenticationFailed) return [];
    throw error;
  }
  try {
    await client.mailboxOpen("INBOX");
    const messages: { subject: string; source: string }[] = [];
    for await (const m of client.fetch("1:*", { envelope: true, source: true })) messages.push({ subject: m.envelope?.subject ?? "", source: m.source?.toString() ?? "" });
    return messages;
  } finally {
    await client.logout();
  }
}
/** Body text of a quoted-printable message (Polish characters arrive encoded). */
export const decodedBody = (source: string) => {
  const body = source.slice(source.indexOf("\r\n\r\n") + 4).replace(/=\r\n/g, "");
  return Buffer.from(body.replace(/=([0-9A-F]{2})/g, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16))), "latin1").toString("utf8");
};
export const header = (source: string, name: string) => source.match(new RegExp(`^${name}: ?(.*(?:\\r\\n[ \\t].*)*)`, "im"))?.[1].replace(/\r\n[ \t]+/g, " ").trim();

/** Adds a GreenMail mailbox; by default it logs in as `jan`, or as its own account (`login` = address = password). */
export async function addGreenMailMailbox(page: Page, email: string, account: { login: string; password: string } = { login: "jan", password: "greenmail-pass-123" }) {
  await page.goto("/mailboxes/new");
  await page.getByLabel("Mailbox address").fill(email);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByLabel("Sender name").fill("Ola Sprzedaż");
  await page.getByLabel("Login").fill(account.login);
  await page.getByLabel("Password", { exact: true }).fill(account.password);
  await page.getByLabel("SMTP server").fill("greenmail");
  await page.getByLabel("SMTP port").fill("3465");
  await page.getByLabel("IMAP server").fill("greenmail");
  await page.getByLabel("IMAP port").fill("3993");
  await page.getByRole("button", { name: "Test and save" }).click();
  await expect(page).toHaveURL(/\/mailboxes$/);
}


export const warmupTick = () => JSON.parse(compose("exec", "-T", "web", "node", "cli.mjs", "warmup-tick", "--any-time").trim().split("\n").at(-1) ?? "{}");

/** Message counts per folder of a GreenMail account (password = address). */
export async function folders(address: string, { unseen = false } = {}) {
  // GreenMail's self-signed test certificate on the loopback; never used outside e2e.
  const client = new ImapFlow({ host: "127.0.0.1", port: 3993, secure: true, tls: { rejectUnauthorized: false }, auth: { user: address, pass: address }, logger: false });
  await client.connect();
  try {
    const counts: Record<string, number> = {};
    for (const folder of await client.list()) {
      const status = await client.status(folder.path, { messages: true, unseen: true });
      counts[folder.path] = status ? ((unseen ? status.unseen : status.messages) ?? 0) : 0;
    }
    return counts;
  } finally {
    await client.logout();
  }
}

/** Replies stored from an address; the worker's own reply-poll may store them before a CLI run does. */
export const repliesFrom = (address: string) => {
  replyPoll();
  return Number(compose("exec", "-T", "db", "psql", "-U", "mailocean", "-d", "mailocean", "-At", "-c", `select count(*) from reply where from_email = '${address.replace(/'/g, "''")}'`).trim());
};

export const mailingTick = () => compose("exec", "-T", "web", "node", "cli.mjs", "mailing-tick");
export const returnsPoll = () => JSON.parse(compose("exec", "-T", "web", "node", "cli.mjs", "returns-poll").trim().split("\n").at(-1) ?? "{}");
export const replyPoll = () => JSON.parse(compose("exec", "-T", "web", "node", "cli.mjs", "reply-poll").trim().split("\n").at(-1) ?? "{}");

/** Sends a message into GreenMail as an outside sender would (plain SMTP on the loopback). */
export async function deliver(message: SendMailOptions) {
  const transport = nodemailer.createTransport({ host: "127.0.0.1", port: 3025, secure: false, ignoreTLS: true });
  await transport.sendMail(message);
  transport.close();
}

/** Puts a message into the spam folder of a GreenMail account (password = address), as its server would. */
export async function deliverToSpam(address: string, raw: string) {
  const client = new ImapFlow({ host: "127.0.0.1", port: 3993, secure: true, tls: { rejectUnauthorized: false }, auth: { user: address, pass: address }, logger: false });
  await client.connect();
  try {
    await client.mailboxCreate("Spam");
    await client.append("Spam", raw);
  } finally {
    await client.logout();
  }
}

export { expect };
