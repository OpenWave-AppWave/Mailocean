import type { FetchMessageObject, ImapFlow } from "imapflow";
import { parseMail, senderOf } from "@/lib/mail-parse";

// Reading a folder that anybody can write to. Everything a sender chose arrives as one block of limited length: the parsed
// lists servers make of a header (ENVELOPE) can be longer than the client takes, which ends the connection, and with it
// every later read of the folder.

/** Of a message's header. A real one has a few kilobytes; one that is longer is asked for again, up to the second limit. */
const HEAD_BYTES = 32 * 1024;
export const LONG_HEAD_BYTES = 256 * 1024;
/** Of the lines with the sender and the subject: decoding a list of thousands of names takes long. */
const LINE_BYTES = 4 * 1024;
const CHUNK = 50;
/** A server answers a search with one line: asked about this many messages at a time, it stays within what the client takes. */
const WINDOW = 5_000;
/** The newest messages a search looks through. */
const MAX_PLACES = 1_000_000;
/** What an answer may have around what was asked for: other rows, or a list of folders. */
const SLACK = 1024 * 1024;
/** The server asks to come back later: about itself, never about one message. */
const LATER = new Set(["UNAVAILABLE", "INUSE", "OVERQUOTA", "THROTTLED"]);
/** Messages with trouble looked at in one run: each costs new connections. The next run goes on after them. */
const MAX_TROUBLES = 5;

export type Head = { uid: number; receivedAt: Date | null; from: string; /** Addresses in a From nobody can read for sure. */ among: string[]; subject: string; /** Lower case, its beginning. */ contentType: string; messageId: string; mentions: string[]; bytes: number };
type Reader<T> = (uid: number) => Promise<T | null>;

const FIELDS = new Set(["from", "subject", "content-type", "message-id", "in-reply-to", "references"]);
const IDS = /<[^<>\s@\u0000-\u001f]{1,200}@[^<>\s\u0000-\u001f]{1,200}>/g;

/** The fields we need, without looking into the others: a list of thousands of recipients is skipped as lines. */
export async function readHead(raw: Buffer): Promise<Omit<Head, "uid" | "receivedAt">> {
  const found = new Map<string, string[]>();
  let current: string[] | undefined;
  // latin1 keeps every byte as it is until the parser decodes it.
  for (const line of raw.toString("latin1").split(/\r?\n/)) {
    if (!line) break;
    if (/^[ \t]/.test(line)) {
      current?.push(line);
      continue;
    }
    const name = line.slice(0, Math.max(0, line.indexOf(":"))).trim().toLowerCase();
    current = FIELDS.has(name) && !found.has(name) ? [line] : undefined;
    if (current) found.set(name, current);
  }
  const lines = (...names: string[]) => names.flatMap((name) => found.get(name) ?? []);
  const parsed = await parseMail(Buffer.from([lines("from"), lines("subject")].filter((field) => field.length).map((field) => field.join("\r\n").slice(0, LINE_BYTES)).join("\r\n") + "\r\n\r\n", "latin1"));
  const { address, among } = senderOf(parsed);
  return {
    from: address.toLowerCase(),
    among,
    subject: parsed.subject ?? "",
    contentType: lines("content-type").join(" ").slice(13, 300).trim().toLowerCase(),
    messageId: lines("message-id").join(" ").match(IDS)?.[0] ?? "",
    mentions: lines("in-reply-to", "references").join(" ").match(IDS) ?? [],
    bytes: raw.length,
  };
}

const allowances = new WeakMap<object, (bytes: number) => void>();

/**
 * The same client, whose connection ends when the server sends more than was asked for (`allow`, before each command). The
 * client keeps every row until the command ends, and the command ends when the server says so.
 */
export function bounded(client: ImapFlow) {
  let most = SLACK;
  const timer = setInterval(() => {
    if (client.stats().received > most) client.close();
  }, 50);
  timer.unref();
  client.once("close", () => clearInterval(timer));
  allowances.set(client, (bytes) => void (most = client.stats().received + bytes + SLACK));
  return client;
}

/** `bytes`: how much the next command asks for, when it is more than a few rows. */
export const allow = (client: ImapFlow, bytes = 0) => allowances.get(client)?.(bytes);

/** `elsewhere`: a folder whose messages prove that the server works, when the one being read has nothing else. */
export function imapSession(connect: () => Promise<ImapFlow>, skipped: (uid: number, reason: string) => Promise<void>, elsewhere?: string) {
  let client: ImapFlow | undefined;
  let lock: { release: () => void } | undefined;
  let folder = "";
  let readOnly = false;
  let validity = "";
  let closed = false;
  let troubles = 0;

  /** The client, for one command (`allow`). */
  const live = (bytes = 0) => {
    if (!client || closed) throw new Error("the session is closed");
    allow(client, bytes);
    return client;
  };
  async function enter() {
    lock = await live().getMailboxLock(folder, { readOnly });
    const box = live().mailbox;
    if (!box) throw new Error("no mailbox");
    if (validity && validity !== String(box.uidValidity)) throw new Error("the folder was rebuilt");
    validity = String(box.uidValidity);
    return box;
  }
  async function open(path: string, lookOnly = false) {
    lock?.release();
    [folder, readOnly, validity] = [path, lookOnly, ""];
    return enter();
  }
  async function renew() {
    client?.close();
    if (closed) throw new Error("the session is closed");
    client = await connect();
    // Closed while it was connecting.
    if (closed) client.close();
    if (folder) await enter();
  }

  /** One search, by UID. A refused one is an error, never an empty folder. */
  async function search(criteria: { uid?: string; seq?: string; since?: Date }) {
    const found = await live().search(criteria, { uid: true });
    if (!Array.isArray(found)) throw new Error("the search was refused");
    return found;
  }
  /**
   * The UIDs from `from` on (and since a day), ascending. Asked for by places in the folder, from its end: UIDs may have
   * wide gaps. What is deleted meanwhile moves messages down, so one can come twice but none is missed.
   */
  async function find(from: number, since?: Date) {
    const found = new Set<number>();
    const box = live().mailbox;
    const exists = box ? box.exists : 0;
    for (let end = exists; end > Math.max(0, exists - MAX_PLACES); end -= WINDOW) {
      const start = Math.max(1, end - WINDOW + 1);
      // A range past the last message also names that one.
      const part = (await search({ seq: `${start}:${end}`, uid: `${from}:*`, ...(since && { since }) })).filter((uid) => uid >= from);
      if (part.length > WINDOW) throw new Error("more than was asked for");
      for (const uid of part) found.add(uid);
      // UIDs grow with the place: below a window without any there are only older ones. One that is not full says nothing,
      // as messages may have been deleted since they were counted.
      if (!since && part.length === 0) break;
    }
    return [...found].sort((a, b) => a - b);
  }

  /** What was asked for did not come: null for a message that is gone, an error for one that is still there. */
  async function gone(uid: number) {
    if ((await search({ uid: String(uid) })).includes(uid)) throw new Error("the message was left out of the answer");
    return null;
  }
  const headOf = async (m: FetchMessageObject, raw: Buffer): Promise<Head> => {
    const at = m.internalDate ? new Date(m.internalDate) : null;
    return { uid: m.uid, receivedAt: at && !Number.isNaN(at.getTime()) ? at : null, ...(await readHead(raw)) };
  };
  const query = (maxLength: number) => ({ uid: true, internalDate: true, bodyParts: [{ key: "HEADER", start: 0, maxLength }] });
  /** The header, if this row has one: a change of flags sends rows of its own, and an empty answer is no empty header. */
  const headerIn = (m: FetchMessageObject | false, limit: number) => (m && Buffer.isBuffer(m.headers) && m.headers.length ? m.headers.subarray(0, limit) : null);
  const head: Reader<Head> = async (uid) => {
    const m = await live(LONG_HEAD_BYTES).fetchOne(String(uid), query(LONG_HEAD_BYTES), { uid: true });
    const raw = headerIn(m, LONG_HEAD_BYTES);
    return m && raw ? headOf(m, raw) : gone(uid);
  };

  /** Another message of the folder reads in the same way: the connection and the server work. Otherwise throws. */
  async function proveOthersRead(uid: number, read: Reader<unknown>) {
    const { exists } = live().mailbox || { exists: 0 };
    // The oldest one first: many of the kind may have come together, but it was here before all of them.
    for (const place of new Set([1, Math.ceil(exists / 2), exists])) {
      try {
        const other = place > 0 && (await live().fetchOne(String(place), { uid: true }));
        if (other && other.uid !== uid && (await read(other.uid)) !== null) return;
      } catch {
        await renew();
      }
    }
    // Only when it is the one message here: others that do not read either say that the folder is in trouble.
    if (elsewhere && elsewhere !== folder && exists <= 1) {
      const [here, was] = [folder, validity];
      const { exists: others } = await open(elsewhere, true);
      // The oldest, as above.
      const other = others > 0 && (await live().fetchOne("1", { uid: true }));
      const reads = other && (await read(other.uid)) !== null;
      await open(here, true);
      if (validity !== was) throw new Error("the folder was rebuilt");
      if (reads) return;
    }
    throw new Error("nothing else in the folder reads");
  }

  /**
   * What `read` gives; null for a message that is gone, or left out: it failed twice, while another one read before and
   * after. Anything else (a lost connection, a server in trouble) is thrown, and nothing is left out.
   */
  async function readable<T>(uid: number, read: Reader<T>): Promise<T | null> {
    const again = async (error: unknown) => {
      const { code, serverResponseCode } = (error ?? {}) as { code?: string; serverResponseCode?: string };
      if (code === "ETHROTTLE" || LATER.has(serverResponseCode ?? "")) throw error;
      await renew();
      await proveOthersRead(uid, read);
    };
    try {
      return await read(uid);
    } catch (first) {
      if (++troubles > MAX_TROUBLES) throw first;
      await again(first);
      try {
        return await read(uid);
      } catch (second) {
        await again(second);
        const code = (second as { code?: unknown } | null)?.code;
        await skipped(uid, typeof code === "string" ? code.slice(0, 60) : "unreadable");
        return null;
      }
    }
  }

  return {
    client: live,
    connect: renew,
    find,
    /** `lookOnly`: nothing in the folder can change, not even what counts as read. */
    open,
    /** The heads of these messages (ascending UIDs), in this order; ones that are gone or left out are missing. */
    async *heads(uids: number[]): AsyncGenerator<Head> {
      for (let i = 0; i < uids.length; i += CHUNK) {
        const chunk = uids.slice(i, i + CHUNK);
        const got = new Map<number, { m: FetchMessageObject; raw: Buffer }>();
        // What the server sends for this chunk is bounded too: past it the connection ends, and each is asked for by itself.
        const asked = chunk.length * (HEAD_BYTES + 1024) + 64 * 1024;
        const reading = live(asked);
        const most = reading.stats().received + asked;
        try {
          for await (const m of reading.fetch(chunk.join(","), query(HEAD_BYTES), { uid: true })) {
            if (reading.stats().received > most) throw new Error("more than was asked for");
            const raw = headerIn(m, HEAD_BYTES);
            // Copied and only for what was asked: a server may send megabytes for each, and rows for any number of others.
            if (raw && chunk.includes(m.uid)) got.set(m.uid, { m: { uid: m.uid, internalDate: m.internalDate } as FetchMessageObject, raw: Buffer.from(raw) });
          }
        } catch {
          await renew();
        }
        for (const uid of chunk) {
          const row = got.get(uid);
          // One that did not come, or came cut, is asked for by itself.
          const one = row && row.raw.length < HEAD_BYTES ? await headOf(row.m, row.raw) : await readable(uid, head);
          if (one && !one.from && one.bytes >= LONG_HEAD_BYTES) await skipped(uid, "header_too_long");
          else if (one) yield one;
        }
      }
    },
    /** The message, cut at `limit`: the server's own claims about its size are not trusted. */
    source: (uid: number, limit: number) =>
      readable(uid, async (id) => {
        const one = await live(limit).fetchOne(String(id), { uid: true, source: { start: 0, maxLength: limit } }, { uid: true });
        return one && Buffer.isBuffer(one.source) && one.source.length ? one.source.subarray(0, limit) : gone(id);
      }),
    close() {
      closed = true;
      client?.close();
    },
  };
}
