import type { FetchMessageObject, ImapFlow } from "imapflow";
import { parseMail } from "@/lib/mail-parse";

// Reading a folder that anybody can write to. Everything a sender chose arrives as one block of limited length: the parsed
// lists servers make of a header (ENVELOPE) can be longer than the client takes, which ends the connection, and with it
// every later read of the folder.

/** Of a message's header; a real one has a few kilobytes, a letter to hundreds of people some dozens. */
const HEAD_BYTES = 64 * 1024;
const CHUNK = 50;
/** Messages with trouble looked at in one run: each costs new connections. The next run goes on after them. */
const MAX_TROUBLES = 5;

export type Head = { uid: number; receivedAt: Date | null; from: string; subject: string; messageId: string; mentions: string[]; bytes: number };

const FIELDS = new Set(["from", "subject", "message-id", "in-reply-to", "references"]);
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
  const parsed = await parseMail(Buffer.from([...lines("from", "subject"), "", ""].join("\r\n"), "latin1"));
  return {
    from: (parsed.from?.value[0]?.address ?? "").toLowerCase(),
    subject: parsed.subject ?? "",
    messageId: lines("message-id").join(" ").match(IDS)?.[0] ?? "",
    mentions: lines("in-reply-to", "references").join(" ").match(IDS) ?? [],
    bytes: raw.length,
  };
}

export function imapSession(connect: () => Promise<ImapFlow>, skipped: (uid: number, reason: string) => Promise<void>) {
  let client: ImapFlow | undefined;
  let lock: { release: () => void } | undefined;
  let folder = "";
  let validity = "";
  let closed = false;
  let troubles = 0;
  /** A message of this folder that was read in this run. */
  let good: number | undefined;

  const live = () => {
    if (!client || closed) throw new Error("the session is closed");
    return client;
  };
  async function enter() {
    lock = await live().getMailboxLock(folder);
    const box = live().mailbox;
    if (!box) throw new Error("no mailbox");
    if (validity && validity !== String(box.uidValidity)) throw new Error("the folder was rebuilt");
    validity = String(box.uidValidity);
    return box;
  }
  async function renew() {
    client?.close();
    if (closed) throw new Error("the session is closed");
    client = await connect();
    // Closed while it was connecting.
    if (closed) client.close();
    if (folder) await enter();
  }
  const headOf = async (m: FetchMessageObject): Promise<Head> => {
    // An answer without the part we asked for is no empty header: taken for one, it would pass over the mail in silence.
    if (!("headers" in m)) throw new Error("no header in the answer");
    const at = m.internalDate ? new Date(m.internalDate) : null;
    return { uid: m.uid, receivedAt: at && !Number.isNaN(at.getTime()) ? at : null, ...(await readHead((m.headers ?? Buffer.alloc(0)).subarray(0, HEAD_BYTES))) };
  };
  const QUERY = { uid: true, internalDate: true, bodyParts: [{ key: "HEADER", start: 0, maxLength: HEAD_BYTES }] };
  const head = async (uid: number) => {
    const m = await live().fetchOne(String(uid), QUERY, { uid: true });
    return m ? headOf(m) : null;
  };

  /** Another message of the folder reads: the connection and the server work. Otherwise throws. */
  async function proveOthersRead(uid: number) {
    if (good !== undefined && good !== uid && (await head(good))) return;
    const all = ((await live().search({ all: true }, { uid: true })) || []).filter((other) => other !== uid);
    // Not its neighbours: many of the kind may have come together. The oldest one was here before all of them.
    all.sort((a, b) => a - b);
    for (const other of new Set([all[0], all[all.length >> 1], all.at(-1)])) {
      if (other === undefined) break;
      try {
        if (!(await head(other))) continue;
        good = other;
        return;
      } catch {
        await renew();
      }
    }
    throw new Error("nothing else in the folder reads");
  }

  /**
   * What `read` gives, or null for a message that is left out: it failed twice, while another one read before and after.
   * Anything else (a lost connection, a server in trouble) is thrown, and nothing is left out.
   */
  async function readable<T>(uid: number, read: () => Promise<T>): Promise<T | null> {
    try {
      const value = await read();
      good = uid;
      return value;
    } catch (first) {
      if (++troubles > MAX_TROUBLES) throw first;
      await renew();
      await proveOthersRead(uid);
      try {
        return await read();
      } catch (second) {
        await renew();
        await proveOthersRead(uid);
        const code = (second as { code?: unknown } | null)?.code;
        await skipped(uid, typeof code === "string" ? code.slice(0, 60) : "unreadable");
        return null;
      }
    }
  }

  return {
    client: live,
    connect: renew,
    async open(path: string) {
      lock?.release();
      [folder, validity, good] = [path, "", undefined];
      return enter();
    },
    /** The heads of these messages (ascending UIDs), in this order; ones that are gone or left out are missing. */
    async *heads(uids: number[]): AsyncGenerator<Head> {
      for (let i = 0; i < uids.length; i += CHUNK) {
        const chunk = uids.slice(i, i + CHUNK);
        const got = new Map<number, FetchMessageObject>();
        let whole = true;
        try {
          for await (const m of live().fetch(chunk.join(","), QUERY, { uid: true })) got.set(m.uid, m);
        } catch {
          whole = false;
          await renew();
        }
        for (const uid of chunk) {
          const m = got.get(uid);
          const one = m ? await headOf(m) : whole ? null : await readable(uid, () => head(uid));
          if (!one) continue;
          good = uid;
          yield one;
        }
      }
    },
    /** The message, cut at `limit`: the server's own claims about its size are not trusted. */
    source: (uid: number, limit: number) =>
      readable(uid, async () => {
        const one = await live().fetchOne(String(uid), { source: { start: 0, maxLength: limit } }, { uid: true });
        return one && one.source ? one.source.subarray(0, limit) : Buffer.alloc(0);
      }),
    close() {
      closed = true;
      client?.close();
    },
  };
}
