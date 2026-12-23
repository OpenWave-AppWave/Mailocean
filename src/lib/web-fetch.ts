import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { Resolver } from "node:dns/promises";
import { GuardError, resolvePublicHost } from "./net-guard";

export type PageError =
  | "invalid_url" | "address_not_allowed" | "host_not_found" | "port_not_allowed" | "too_many_redirects"
  | "http_error" | "not_html" | "too_large" | "timeout" | "network";
export type Page = { url: string; title: string; description: string; text: string };
type Result = { ok: true; page: Page } | { ok: false; error: PageError };
type Deps = {
  vet?: (host: string) => Promise<string>;
  timeoutMs?: number;
  /** Test seam: TCP port to connect to instead of the URL's (the URL itself must still use 80/443). */
  port?: number;
};

const MAX_BYTES = 1024 * 1024;
const MAX_REDIRECTS = 3;
const MAX_TEXT = 6000;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const TYPES = new Set(["text/html", "application/xhtml+xml", "text/plain"]);
const HEADERS = {
  "User-Agent": "Mozilla/5.0 (compatible; MailOceanBot/1.0)",
  Accept: "text/html,application/xhtml+xml;q=0.9,text/plain;q=0.8",
  "Accept-Language": "pl,en;q=0.8",
};

// Not the system's lookup: its few threads are shared with everything that sends mail, and a silent name server would hold
// one long after the page's deadline.
const resolver = new Resolver({ timeout: 3_000, tries: 1 });
const vetted = async (host: string) => {
  let silent = false;
  return resolvePublicHost(host, async () => {
    const found = await Promise.allSettled([resolver.resolve4(host), resolver.resolve6(host)]);
    silent = found.every((r) => r.status === "rejected") && found.some((r) => r.status === "rejected" && ["ETIMEOUT", "ESERVFAIL"].includes((r.reason as { code?: string }).code ?? ""));
    return found.flatMap((r) => (r.status === "fulfilled" ? r.value.map((address) => ({ address })) : []));
  }).catch((error) => {
    // No answer is not "no such host": a browser may still get there.
    throw silent ? new Error("silent name server") : error;
  });
};

const fail = (error: PageError): Result => ({ ok: false, error });

function urlError(url: URL): PageError | null {
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) return "invalid_url";
  if (url.port && url.port !== "80" && url.port !== "443") return "port_not_allowed";
  return null;
}

/** Fetches one public web page (SR-1101): every hop is re-checked and connects only to the vetted address. */
export async function fetchPage(url: string, deps: Deps = {}): Promise<Result> {
  const controller = new AbortController();
  const { promise: deadline, resolve } = Promise.withResolvers<Result>();
  const timer = setTimeout(() => {
    controller.abort();
    resolve(fail("timeout"));
  }, deps.timeoutMs ?? 10_000);
  try {
    return await Promise.race([follow(url, deps.vet ?? vetted, controller.signal, deps.port), deadline]);
  } catch {
    return fail(controller.signal.aborted ? "timeout" : "network");
  } finally {
    clearTimeout(timer);
  }
}

async function follow(start: string, vet: (host: string) => Promise<string>, signal: AbortSignal, port?: number): Promise<Result> {
  let url: URL;
  try {
    url = new URL(start);
  } catch {
    return fail("invalid_url");
  }
  for (let hop = 0; ; hop++) {
    const bad = urlError(url);
    if (bad) return fail(bad);
    const host = url.hostname.replace(/^\[(.*)\]$/, "$1");
    let address: string;
    try {
      address = await vet(host);
    } catch (error) {
      if (error instanceof GuardError) return fail(error.code);
      throw error;
    }
    const res = await open(url, host, address, signal, port);
    const status = res.statusCode ?? 0;
    if (REDIRECTS.has(status)) {
      res.destroy();
      const location = res.headers.location;
      if (!location) return fail("http_error");
      if (hop >= MAX_REDIRECTS) return fail("too_many_redirects");
      try {
        url = new URL(location, url);
      } catch {
        return fail("invalid_url");
      }
      continue;
    }
    if (status < 200 || status > 299) {
      res.destroy();
      return fail("http_error");
    }
    const contentType = res.headers["content-type"] ?? "";
    const type = contentType.split(";")[0].trim().toLowerCase();
    if (!TYPES.has(type)) {
      res.destroy();
      return fail("not_html");
    }
    if (Number(res.headers["content-length"]) > MAX_BYTES) {
      res.destroy();
      return fail("too_large");
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of res as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > MAX_BYTES) {
        res.destroy();
        return fail("too_large");
      }
      chunks.push(chunk);
    }
    const charset = /charset=["']?([\w.:-]+)/i.exec(contentType)?.[1];
    let decoder: TextDecoder;
    try {
      decoder = new TextDecoder(charset ?? "utf-8");
    } catch {
      decoder = new TextDecoder();
    }
    const body = decoder.decode(Buffer.concat(chunks));
    const page = type === "text/plain" ? { title: "", description: "", text: toLines(body) } : htmlToText(body);
    return { ok: true, page: { url: url.href, ...page } };
  }
}

function open(url: URL, host: string, address: string, signal: AbortSignal, port?: number): Promise<IncomingMessage> {
  const family = isIP(address);
  // Connect to the vetted address so a second DNS answer cannot move the socket; the name stays for SNI and certificate checks.
  const lookup: LookupFunction = (_name, options, callback) =>
    options.all ? callback(null, [{ address, family }]) : callback(null, address, family);
  const request = url.protocol === "https:" ? httpsRequest : httpRequest;
  const { promise, resolve, reject } = Promise.withResolvers<IncomingMessage>();
  request(url, {
    headers: HEADERS,
    signal,
    agent: false,
    lookup: family ? lookup : undefined,
    servername: isIP(host) ? undefined : host,
    ...(port ? { port } : {}),
  }, resolve).on("error", reject).end();
  return promise;
}

const SKIPPED = ["script", "style", "noscript", "svg", "template", "title"];
const CLOSERS = new Map(SKIPPED.map((name) => [name, new RegExp(`</${name}\\b`, "gi")]));
const BLOCKS = new Set([
  "address", "article", "aside", "blockquote", "br", "dd", "div", "dl", "dt", "figcaption", "figure", "footer", "form",
  "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "li", "main", "nav", "ol", "p", "pre", "section", "table", "tr", "ul",
]);
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** Visible text of an HTML page. A single forward scan with indexOf, so hostile markup stays linear. */
export function htmlToText(html: string): { title: string; description: string; text: string } {
  let title = "", description = "", ogDescription = "", text = "", inHead = false, pos = 0, metas = 0;
  while (pos < html.length) {
    const lt = html.indexOf("<", pos);
    if (lt === -1) {
      if (!inHead) text += html.slice(pos);
      break;
    }
    if (!inHead) text += html.slice(pos, lt);
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      if (end === -1) break;
      pos = end + 3;
      continue;
    }
    if (!/[a-zA-Z/!?]/.test(html[lt + 1] ?? "")) {
      if (!inHead) text += "<";
      pos = lt + 1;
      continue;
    }
    const gt = html.indexOf(">", lt + 1);
    if (gt === -1) break;
    pos = gt + 1;
    const tag = html.slice(lt + 1, gt);
    const name = /^\/?([a-zA-Z][a-zA-Z0-9-]*)/.exec(tag)?.[1].toLowerCase();
    if (!name) continue;
    const closing = tag.startsWith("/");
    const closer = CLOSERS.get(name);
    if (closer && !closing && !tag.endsWith("/")) {
      closer.lastIndex = pos;
      const match = closer.exec(html);
      if (!match) break;
      if (name === "title" && !title) title = html.slice(pos, Math.min(match.index, pos + 1000));
      const end = html.indexOf(">", match.index);
      pos = end === -1 ? html.length : end + 1;
    } else if (name === "head") inHead = !closing;
    else if (name === "body") inHead = false;
    else if (name === "meta" && tag.length <= 512 && metas++ < 50 && !(description && ogDescription)) {
      const attrs: Record<string, string> = {};
      for (const [, key, a, b, c] of tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) {
        attrs[key.toLowerCase()] = a ?? b ?? c;
      }
      const kind = (attrs.name ?? attrs.property)?.toLowerCase();
      if (kind === "description") description ||= attrs.content ?? "";
      else if (kind === "og:description") ogDescription ||= attrs.content ?? "";
    } else if (!inHead && BLOCKS.has(name)) text += "\n";
    else if (!inHead && (name === "td" || name === "th")) text += " ";
  }
  return { title: clean(decode(title)).slice(0, 200), description: clean(decode(description || ogDescription)).slice(0, 500), text: toLines(decode(text)) };
}

function decode(s: string): string {
  return s.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(amp|lt|gt|quot|apos|nbsp));/gi, (_m, dec?: string, hex?: string, named?: string) => {
    if (named) return ENTITIES[named.toLowerCase()];
    const code = dec ? Number(dec) : parseInt(hex!, 16);
    return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : "\ufffd";
  });
}

const clean = (s: string) => s.replace(/\s+/g, " ").trim();

function toLines(s: string): string {
  const text = s.split("\n").map(clean).filter(Boolean).join("\n").slice(0, MAX_TEXT);
  return /[\ud800-\udbff]$/.test(text) ? text.slice(0, -1) : text;
}
