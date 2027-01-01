import { createServer, type Socket } from "node:net";
import { ImapFlow } from "imapflow";
import { expect, it } from "vitest";
import { cpuTimer } from "@/test/cpu-timer";
import { bounded, imapSession, readHead } from "./imap-session";
import { fetchInbox, type InboxHandlers, inspectWarmup } from "./mail-connection";

type Mail = { from?: string; text?: string; id?: string; to?: string };
const mail = ({ from = "klient@example.com", text = "tak", id = "", to = "x@y.pl" }: Mail) => Buffer.from(`To: ${to}\r\nFrom: ${from}\r\nSubject: s\r\nMessage-ID: ${id}\r\n\r\n${text}`);
const lost = (code = "NoConnection") => Object.assign(new Error("gone"), { code });

type Odd = {
  /** These end the connection when touched; `sourceOnly`: when read whole. */
  deadly?: number[];
  sourceOnly?: boolean;
  /** Whether the n-th request still gets an answer. */
  goes?: (n: number) => boolean;
  /** The answer to a request that names these messages, or to a search. */
  refuse?: (what: { uid?: number; source?: boolean; search?: boolean }) => object | undefined;
  /** Rows of a FETCH as they really come. */
  rows?: (uid: number, row: object) => object[];
};
function server(mails: Record<number, Mail>, { deadly = [], sourceOnly = false, goes = () => true, refuse = () => undefined, rows = (_uid, row) => [row] }: Odd = {}) {
  let requests = 0;
  let connections = 0;
  let received = 0;
  const all = Object.keys(mails).map(Number);
  const connect = async () => {
    let alive = true;
    const ask = (what: { uid?: number; source?: boolean; search?: boolean } = {}) => {
      if (!alive) throw lost();
      if (!goes(++requests) || (what.uid && deadly.includes(what.uid) && (what.source || !sourceOnly))) {
        alive = false;
        throw lost();
      }
      const error = refuse(what);
      if (error) throw Object.assign(new Error("NO"), error);
    };
    if (!goes(++requests)) throw lost("ECONNREFUSED");
    connections++;
    const row = (uid: number, limit: number) => ({ uid, internalDate: new Date(), headers: mail(mails[uid]).subarray(0, limit) });
    type Query = { source?: { maxLength: number }; bodyParts?: { maxLength: number }[] };
    return {
      mailbox: { uidValidity: BigInt(7), uidNext: (all.at(-1) ?? 0) + 1, exists: all.length },
      getMailboxLock: async () => (ask(), { release() {} }),
      search: async (q: { uid?: string; seq?: string }) => {
        ask({ search: true });
        const [first, last] = (q.seq ?? `1:${all.length}`).split(":").map(Number);
        // The client takes 64 KB in one line.
        if (last - first >= 5_000) throw lost();
        const [from, to] = (q.uid ?? "1:*").split(":");
        return all.slice(first - 1, last).filter((uid) => (to === undefined ? uid === Number(from) : uid >= Number(from)));
      },
      async *fetch(range: string, q: Query) {
        for (const uid of range.split(",").map(Number)) {
          ask({ uid });
          for (const one of mails[uid] ? rows(uid, row(uid, q.bodyParts?.[0].maxLength ?? 0)) : []) {
            received += (one as { headers?: Buffer }).headers?.length ?? 0;
            yield one;
          }
        }
      },
      fetchOne: async (range: string, q: Query, options?: { uid: boolean }) => {
        const uid = options?.uid ? Number(range) : all[Number(range) - 1];
        ask(q.source || q.bodyParts ? { uid, source: Boolean(q.source) } : {});
        if (!mails[uid]) return false;
        const answer = q.source ? { uid, source: mail(mails[uid]).subarray(0, q.source.maxLength) } : q.bodyParts ? row(uid, q.bodyParts[0].maxLength) : { uid };
        return rows(uid, answer)[0] ?? false;
      },
      stats: () => ({ sent: 0, received }),
      list: async () => (ask(), [{ name: "INBOX", path: "INBOX" }, { name: "MailOcean Warmup", path: "w" }]),
      messageFlagsAdd: async () => ask(),
      messageMove: async () => ask(),
      close: () => void (alive = false),
    } as unknown as ImapFlow;
  };
  return { connect, count: () => ({ requests, connections, received }) };
}

async function read(connect: () => Promise<ImapFlow>, lastUid = 0, on: Partial<InboxHandlers> = {}) {
  const seen = { read: [] as number[], skipped: [] as number[], cursor: lastUid as number | null, error: null as string | null };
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

it("finds the spam folder by what the server says it is, then by its name, and only looks", async () => {
  type Folder = { name: string; path: string; specialUse?: string };
  const opened = async (folders: Folder[]) => {
    const locks: [string, unknown][] = [];
    const { connect } = server({ 3: {} });
    const client = async () => Object.assign(await connect(), { list: async () => folders, getMailboxLock: async (path: string, options: unknown) => (locks.push([path, options]), { release() {} }) }) as unknown as ImapFlow;
    const read: number[] = [];
    const done = await fetchInbox({ host: "x", port: 993 }, { username: "u", password: "p" }, { uidValidity: null, lastUid: null, since: new Date(0) }, () => 1000, { message: async (m) => void read.push(m.uid), skipped: async () => {}, progress: async () => {} }, client, "junk");
    return { done, locks, read };
  };
  const inbox = { name: "INBOX", path: "INBOX" };
  const look = { readOnly: true };
  for (const [folder, others] of [
    [{ name: "Spam", path: "[Gmail]/Spam", specialUse: "\\Junk" }, [{ name: "Trash", path: "[Gmail]/Trash", specialUse: "\\Trash" }]],
    [{ name: "Wiadomości-śmieci", path: "Wiadomości-śmieci", specialUse: "\\Junk" }, [{ name: "Spam", path: "Moje/Spam" }]],
    [{ name: "Junk Email", path: "Junk Email" }, []],
    [{ name: "spam", path: "INBOX.spam" }, []],
  ] as [Folder, Folder[]][]) expect(await opened([inbox, ...others, folder])).toEqual({ done: true, locks: [[folder.path, look]], read: [3] });
  await expect(opened([])).rejects.toThrow("empty");
  expect(await opened([inbox, { name: "Spam reports", path: "Spam reports" }])).toEqual({ done: null, locks: [], read: [] });
});

it("passes over the only message in spam that cannot be read, when the inbox can", async () => {
  const poll = async (inbox: Record<number, Mail>, unread = [5]) => {
    const [spam, other] = [server(Object.fromEntries(unread.map((uid) => [uid, {}])), { deadly: unread }), server(inbox)];
    const client = async () => {
      const [a, b] = [await spam.connect(), await other.connect()];
      let on = a;
      // One connection with two folders: it ends for both.
      const close = () => (a.close(), b.close());
      const of = (name: string) => async (...args: unknown[]) => {
        try {
          return await (on as unknown as Record<string, (...args: unknown[]) => unknown>)[name](...args);
        } catch (error) {
          close();
          throw error;
        }
      };
      return {
        get mailbox() { return on.mailbox; },
        list: async () => [{ name: "INBOX", path: "INBOX" }, { name: "Spam", path: "Spam" }],
        getMailboxLock: async (path: string) => (on = path === "Spam" ? a : b).getMailboxLock(path),
        search: of("search"), fetchOne: of("fetchOne"), stats: () => a.stats(), close,
        fetch: (...args: Parameters<ImapFlow["fetch"]>) => on.fetch(...args),
      } as unknown as ImapFlow;
    };
    const skipped: [string, number][] = [];
    const done = await fetchInbox({ host: "x", port: 993 }, { username: "u", password: "p" }, { uidValidity: null, lastUid: null, since: new Date(0) }, () => 1000, { message: async () => {}, skipped: async (validity, uid) => void skipped.push([validity, uid]), progress: async () => {} }, client, "junk").catch((error) => String(error.message));
    return { done, skipped };
  };
  expect(await poll({ 1: {} })).toEqual({ done: true, skipped: [["7:Spam", 5]] });
  // Nothing proves that the server works.
  expect(await poll({})).toMatchObject({ done: "nothing else in the folder reads", skipped: [] });
  // Several that do not read: the folder is in trouble, and an answer may be among them.
  expect(await poll({ 1: {} }, [5, 6])).toMatchObject({ done: "nothing else in the folder reads", skipped: [] });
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
  expect(await read(connect, first.cursor ?? 0)).toMatchObject({ skipped: [7, 8], cursor: 20, error: null });
});

it("a connection lost at any moment leaves nothing out: the next run reads the rest", async () => {
  const mails = { 1: {}, 2: { from: "obcy@example.com" }, 3: {}, 4: {} };
  const whole = server(mails);
  await read(whole.connect);
  for (let last = 0; last <= whole.count().requests; last++) {
    // Down for good from that request on.
    const cut = await read(server(mails, { goes: (n) => n <= last }).connect);
    expect(cut.skipped, `after ${last}`).toEqual([]);
    const rest = await read(server(mails).connect, cut.cursor ?? 0);
    expect([...new Set([...cut.read, ...rest.read])], `after ${last}`).toEqual([1, 3, 4]);
    // Down for one request only: nothing is left out either.
    const blink = await read(server(mails, { goes: (n) => n !== last }).connect);
    expect(blink.skipped, `without ${last}`).toEqual([]);
  }
});

const folder = (n: number, one: Mail = {}) => Object.fromEntries(Array.from({ length: n }, (_, i) => [i + 1, one]));

it("reads a folder and a backlog of any size, and leaves the unreadable one out there too", async () => {
  const mails = { ...folder(12_000), 12_001: {}, 12_002: {} };
  expect(await read(server(mails, { deadly: [12_001] }).connect, 12_000)).toEqual({ read: [12_002], skipped: [12_001], cursor: 12_002, error: null });
  const strangers = server(folder(12_000, { from: "obcy@example.com" }));
  expect(await read(strangers.connect)).toMatchObject({ cursor: 2_000, error: null });
  expect(await read(strangers.connect, 11_000)).toMatchObject({ cursor: 12_000, error: null });
});

it("keeps its place over mail nobody wants when the run is cut", async () => {
  const cut = await read(server(folder(500, { from: "obcy@example.com" }), { goes: (n) => n < 300 }).connect);
  expect(cut.error).not.toBeNull();
  expect(cut.cursor).toBe(250);
});

it("misses nothing when a message is deleted between counting and searching, or the server says less than it could", async () => {
  // Counted 12,000, and the newest is gone at the first search.
  const { connect } = server(folder(12_000));
  const shrinking = async () => {
    const client = await connect();
    const search = client.search.bind(client);
    return Object.assign(client, { search: async (...args: Parameters<typeof search>) => ((await search(...args)) as number[]).filter((uid) => uid !== 12_000) });
  };
  expect((await read(shrinking)).read.slice(0, 3)).toEqual([1, 2, 3]);
  // No UIDNEXT, and an answer without what there is: the place is kept.
  const empty = async () => Object.assign(await connect(), { mailbox: { uidValidity: BigInt(7), exists: 4 }, search: async () => [] });
  expect(await read(empty, 2)).toMatchObject({ read: [], cursor: 2, error: null });
  let first: number | null = 9;
  await fetchInbox({ host: "x", port: 993 }, { username: "u", password: "p" }, { uidValidity: null, lastUid: null, since: new Date(0) }, () => 1, { message: async () => {}, skipped: async () => {}, progress: async (_v, uid) => void (first = uid) }, empty);
  expect(first).toBeNull();
});

it("a refused search is no empty folder", async () => {
  const { connect } = server({ 1: {}, 2: {} });
  const refusing = async () => Object.assign(await connect(), { search: async () => false });
  expect(await read(refusing)).toMatchObject({ read: [], cursor: 0, error: "the search was refused" });
});

it("leaves nothing out while the server cannot give any message whole, or asks to come back later", async () => {
  const mails = { 1: {}, 2: {}, 3: {} };
  for (const refuse of [{ responseStatus: "NO" }, { code: "NoConnection" }]) expect(await read(server(mails, { refuse: (what) => (what.source ? refuse : undefined) }).connect)).toMatchObject({ read: [], skipped: [], cursor: 0, error: expect.any(String) });
  for (const refuse of [{ responseStatus: "NO", serverResponseCode: "UNAVAILABLE" }, { code: "ETHROTTLE" }]) expect(await read(server(mails, { refuse: (what) => (what.uid === 2 ? refuse : undefined) }).connect, 1)).toMatchObject({ read: [], skipped: [], cursor: 1, error: expect.any(String) });
  // One message only: that is the message.
  expect(await read(server(mails, { deadly: [2], sourceOnly: true }).connect)).toEqual({ read: [1, 3], skipped: [2], cursor: 3, error: null });
});

it("takes a row without a header, or none at all, for what it is", async () => {
  const mails = { 1: {}, 2: {}, 3: {} };
  // Somebody marks a message as read meanwhile: another row for it.
  expect(await read(server(mails, { rows: (uid, row) => [row, { uid, flags: new Set(["\\Seen"]) }] }).connect)).toMatchObject({ read: [1, 2, 3], skipped: [], error: null });
  // NIL, empty (the header, or the whole message), or left out although it is there.
  for (const rows of [(uid: number, row: object) => [uid === 2 ? { uid, headers: false } : row], (uid: number, row: object) => [uid === 2 ? { uid, headers: Buffer.alloc(0) } : row], (uid: number, row: object) => (uid === 2 ? [] : [row]), (uid: number, row: object) => [uid === 2 && "source" in row ? { uid, source: Buffer.alloc(0) } : row]]) expect(await read(server(mails, { rows }).connect)).toMatchObject({ read: [1, 3], skipped: [2], cursor: 3, error: null });
});

it("takes no more from a server than it asked for", async () => {
  const mails = folder(50);
  // For each message a million bytes, and a row for another one.
  const big = Buffer.concat([mail({}), Buffer.alloc(1_000_000)]);
  const flood = server(mails, { rows: (uid, row) => ("source" in row ? [row] : [{ uid, headers: big }, { uid: uid + 1000, headers: big }]) });
  expect(await read(flood.connect)).toMatchObject({ read: Object.keys(mails).map(Number), skipped: [], error: null });
  expect(flood.count().received).toBeLessThan(5_000_000);
});

it("finds the sender behind thousands of recipients", async () => {
  const to = (n: number) => Array.from({ length: n }, (_, i) => `u${i}@example.com`).join(",\r\n ");
  expect(await read(server({ 1: { to: to(5_000) }, 2: { to: to(20_000) }, 3: {} }).connect)).toEqual({ read: [1, 3], skipped: [2], cursor: 3, error: null });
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
  expect(await readHead(Buffer.from("Subject: Report domain: x.pl\r\n\r\n"))).toMatchObject({ from: "", subject: "Report domain: x.pl" });
  for (const [written, from] of [
    ["MAILER-DAEMON", "mailer-daemon"],
    ["Mail Delivery System <MAILER-DAEMON>", "mailer-daemon"],
    ["postmaster (Mail System)", "postmaster"],
    ["undisclosed: Ala <A@b.pl>, c@d.pl;", "a@b.pl"],
    ["Kowalski, Jan <jan@b.pl>", "jan@b.pl"],
    ["postmaster <ktos@b.pl>", "ktos@b.pl"],
    ["Ala", ""],
    ["g:;", ""],
  ]) expect((await readHead(Buffer.from(`From: ${written}\r\n\r\n`))).from, written).toBe(from);
  const took = cpuTimer();
  await readHead(Buffer.from(`From: ${"a,".repeat(120_000)}\r\n`));
  expect(took()).toBeLessThan(100);
  // Cut in the middle, without an end, or not a header at all.
  for (const raw of ["", "Subject: a", "\u0000\u0001", `From: a@b.pl\r\nSubject: ${"x".repeat(70_000)}`]) await expect(readHead(Buffer.from(raw))).resolves.toBeTruthy();
});

/** A real client and a server that never ends its answer to `flood`. */
async function flooded(flood: string, row: string, run: (session: ReturnType<typeof imapSession>) => Promise<unknown>) {
  let sent = 0;
  const pour = (socket: Socket) => {
    if (socket.destroyed) return;
    const block = row.repeat(Math.ceil(65_536 / row.length));
    sent += block.length;
    if (socket.write(block)) setImmediate(pour, socket);
    else socket.once("drain", () => pour(socket));
  };
  const listener = createServer((socket) => {
    socket.on("error", () => {});
    socket.write("* OK [CAPABILITY IMAP4rev1 UIDPLUS] ready\r\n");
    socket.on("data", (data) => {
      for (const line of data.toString().split("\r\n").filter(Boolean)) {
        const [tag, ...command] = line.split(" ");
        if (command.join(" ").startsWith(flood)) return pour(socket);
        if (command[0] === "SELECT") socket.write("* 3 EXISTS\r\n* OK [UIDVALIDITY 7] ok\r\n* OK [UIDNEXT 4] ok\r\n");
        if (command[0] === "CAPABILITY") socket.write("* CAPABILITY IMAP4rev1 UIDPLUS\r\n");
        if (command[0] === "LIST") socket.write('* LIST () "/" INBOX\r\n');
        socket.write(`${tag} OK done\r\n`);
      }
    });
  });
  await new Promise<void>((done) => listener.listen(0, "127.0.0.1", done));
  const { port } = listener.address() as { port: number };
  const session = imapSession(async () => {
    const client = bounded(new ImapFlow({ host: "127.0.0.1", port, secure: false, doSTARTTLS: false, auth: { user: "u", pass: "p" }, logger: false, disableAutoIdle: true }));
    client.on("error", () => {});
    await client.connect();
    return client;
  }, async () => {});
  try {
    await expect((async () => {
      await session.connect();
      await session.open("INBOX");
      await run(session);
    })()).rejects.toThrow();
  } finally {
    session.close();
    listener.close();
  }
  return sent;
}

it.each([
  ["a list of folders", "LIST", '* LIST () "/" "f"\r\n', (s) => s.client().list()],
  ["a search", "UID SEARCH", `* SEARCH${" 5".repeat(4_000)}\r\n`, (s) => s.find(1)],
  ["one message", "UID FETCH", `* 1 FETCH (UID 1 BODY[] {1000}\r\n${"x".repeat(1000)})\r\n`, (s) => s.source(1, 1000)],
] as [string, string, string, (s: ReturnType<typeof imapSession>) => Promise<unknown>][])("an answer without an end ends the connection: %s", async (_name, flood, row, run) => {
  // For one message the connection is made again a few times.
  expect(await flooded(flood, row, run)).toBeLessThan(400 * 1024 * 1024);
}, 15_000);

it("a search that names more messages than were asked about is refused", async () => {
  const { connect } = server(folder(3));
  const lying = async () => Object.assign(await connect(), { search: async () => Array.from({ length: 5_001 }, (_, i) => i + 1) });
  expect(await read(lying)).toMatchObject({ read: [], cursor: 0, error: "more than was asked for" });
});
