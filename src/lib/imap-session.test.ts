import type { ImapFlow } from "imapflow";
import { expect, it } from "vitest";
import { readHead } from "./imap-session";
import { fetchInbox, type InboxHandlers, inspectWarmup } from "./mail-connection";

type Mail = { from?: string; text?: string; id?: string };
const mail = ({ from = "klient@example.com", text = "tak", id = "" }: Mail) => Buffer.from(`From: ${from}\r\nSubject: s\r\nMessage-ID: ${id}\r\n\r\n${text}`);

/** A server with these messages. `deadly` ones end the connection when touched; `goes(n)` decides whether the n-th request still gets an answer. */
function server(mails: Record<number, Mail>, { deadly = [], goes = () => true }: { deadly?: number[]; goes?: (n: number) => boolean } = {}) {
  let requests = 0;
  let connections = 0;
  const connect = async () => {
    let alive = true;
    const ask = (uids: number[] = []) => {
      if (!alive) throw Object.assign(new Error("gone"), { code: "NoConnection" });
      if (goes(++requests) && !uids.some((uid) => deadly.includes(uid))) return;
      alive = false;
      throw Object.assign(new Error("gone"), { code: "NoConnection" });
    };
    if (!goes(++requests)) throw Object.assign(new Error("refused"), { code: "ECONNREFUSED" });
    connections++;
    const all = () => Object.keys(mails).map(Number);
    const row = (uid: number) => ({ uid, internalDate: new Date(), headers: mail(mails[uid]) });
    return {
      mailbox: { uidValidity: BigInt(7), uidNext: 1000 },
      getMailboxLock: async () => (ask(), { release() {} }),
      search: async (q: { uid?: string }) => (ask(), all().filter((uid) => uid >= Number(q.uid?.split(":")[0] ?? 0))),
      async *fetch(range: string) {
        // Messages come one by one until the one that ends it.
        for (const uid of range.split(",").map(Number)) {
          ask([uid]);
          if (mails[uid]) yield row(uid);
        }
      },
      fetchOne: async (range: string, q: { source?: unknown }) => (ask([Number(range)]), q.source ? { source: mail(mails[Number(range)]) } : row(Number(range))),
      list: async () => (ask(), [{ name: "INBOX", path: "INBOX" }, { name: "MailOcean Warmup", path: "w" }]),
      messageFlagsAdd: async () => ask(),
      messageMove: async () => ask(),
      close: () => void (alive = false),
    } as unknown as ImapFlow;
  };
  return { connect, count: () => ({ requests, connections }) };
}

async function read(connect: () => Promise<ImapFlow>, lastUid = 0, on: Partial<InboxHandlers> = {}) {
  const seen = { read: [] as number[], skipped: [] as number[], cursor: lastUid, error: null as string | null };
  await fetchInbox({ host: "x", port: 993 }, { username: "u", password: "p" }, { uidValidity: "7", lastUid, since: new Date(0) }, (h) => (h.from === "obcy@example.com" ? 0 : 1000), {
    message: async (m) => void seen.read.push(m.uid),
    skipped: async (_v, uid) => void seen.skipped.push(uid),
    progress: async (_v, uid) => void (seen.cursor = uid),
    ...on,
  }, connect).catch((error) => void (seen.error = error.code ?? error.message));
  return seen;
}

it("reads what the filter wants, in order, and moves past the rest", async () => {
  expect(await read(server({ 3: {}, 5: { from: "obcy@example.com" }, 9: {} }).connect, 2)).toEqual({ read: [3, 9], skipped: [], cursor: 9, error: null });
  expect(await read(server({ 3: {} }).connect, 3)).toEqual({ read: [], skipped: [], cursor: 3, error: null });
});

it("passes over the one message that ends every connection, and reads those around it", async () => {
  expect(await read(server({ 1: {}, 2: {}, 3: {}, 4: {} }, { deadly: [2] }).connect)).toEqual({ read: [1, 3, 4], skipped: [2], cursor: 4, error: null });
  // The first and the only new one: what was read before proves that the folder works.
  expect(await read(server({ 1: {}, 2: {} }, { deadly: [2] }).connect, 1)).toEqual({ read: [], skipped: [2], cursor: 2, error: null });
});

it("waits with a message as long as nothing else shows that the folder reads", async () => {
  expect(await read(server({ 1: {} }, { deadly: [1] }).connect)).toMatchObject({ read: [], skipped: [], cursor: 0, error: expect.any(String) });
});

it("limits the work of one run, and the next one goes on", async () => {
  const mails = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [i + 1, {}]));
  const { connect, count } = server(mails, { deadly: [2, 3, 4, 5, 6, 7, 8] });
  const first = await read(connect);
  expect(first).toMatchObject({ read: [1], skipped: [2, 3, 4, 5, 6], cursor: 6 });
  expect(count().connections).toBeLessThan(40);
  expect(await read(connect, first.cursor)).toMatchObject({ skipped: [7, 8], cursor: 20, error: null });
});

it("a connection lost at any moment leaves nothing out: the next run reads the rest", async () => {
  const mails = { 1: {}, 2: { from: "obcy@example.com" }, 3: {}, 4: {} };
  const whole = server(mails);
  await read(whole.connect);
  for (let last = 0; last <= whole.count().requests; last++) {
    // Down for good from that request on.
    const cut = await read(server(mails, { goes: (n) => n <= last }).connect);
    expect(cut.skipped, `after ${last}`).toEqual([]);
    const rest = await read(server(mails).connect, cut.cursor);
    expect([...new Set([...cut.read, ...rest.read])], `after ${last}`).toEqual([1, 3, 4]);
    // Down for one request only: nothing is left out either.
    const blink = await read(server(mails, { goes: (n) => n !== last }).connect);
    expect(blink.skipped, `without ${last}`).toEqual([]);
  }
});

it("an error of ours while storing is no unreadable message", async () => {
  const failed = await read(server({ 1: {}, 2: {} }).connect, 0, { message: async () => Promise.reject(Object.assign(new Error("db"), { code: "57P01" })) });
  expect(failed).toMatchObject({ skipped: [], cursor: 0, error: "57P01" });
});

it("finds a warm-up message next to an unreadable one", async () => {
  const { connect } = server({ 1: {}, 2: {}, 3: { id: "<w1@example.com>" } }, { deadly: [2] });
  expect(await inspectWarmup({ host: "x", port: 993 }, { username: "u", password: "p" }, ["<w1@example.com>"], connect)).toEqual(new Map([["<w1@example.com>", "inbox"]]));
});

it("reads a head with fields of any length and number", async () => {
  const many = Array.from({ length: 3000 }, (_, i) => `u${i}@example.com`).join(",\r\n ");
  const head = await readHead(Buffer.from(`To: ${many}\r\nFrom: =?utf-8?Q?Pawe=C5=82?= <Pawel@Example.com>\r\nSubject: Re:\r\n =?utf-8?Q?za=C5=BC?=\r\nIn-Reply-To: <a@b.pl>\r\nReferences: <c@d.pl>\r\n <a@b.pl>\r\nMessage-Id: <m@x.pl>\r\n\r\nFrom: z@z.pl`));
  expect(head).toMatchObject({ from: "pawel@example.com", subject: "Re: zaż", messageId: "<m@x.pl>", mentions: ["<a@b.pl>", "<c@d.pl>", "<a@b.pl>"] });
  // Cut in the middle, without an end, or not a header at all.
  for (const raw of ["", "Subject: a", "\u0000\u0001", `From: a@b.pl\r\nSubject: ${"x".repeat(70_000)}`]) await expect(readHead(Buffer.from(raw))).resolves.toBeTruthy();
});
