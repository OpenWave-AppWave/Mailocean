// What a brand's message may hold, and its variables. A document comes from the editor (TipTap JSON), so from a browser:
// it is rebuilt here from the known elements, and anything else is dropped or refused. No imports: the editor uses it too.

export type Align = "left" | "center" | "right";
export type Mark = { type: "bold" | "italic" | "underline" | "strike" } | { type: "link"; attrs: { href: string } };
export type MailNode = { type: string; attrs?: Record<string, string | number>; marks?: Mark[]; text?: string; content?: MailNode[] };

export const MAX_DOC_BYTES = 200_000;
const MAX_NODES = 3000;
const MAX_DEPTH = 12;
/** Places for values in one message: each may grow by the length of its value. */
const MAX_VARIABLES = 300;
export const MAX_IMAGE_WIDTH = 560;

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const LIBRARY_IMAGE = new RegExp(`^/api/media/(${UUID})$`);
/** The library file an image of a document shows; null for any other address. */
export const imageId = (src: unknown) => (typeof src === "string" ? (LIBRARY_IMAGE.exec(src)?.[1] ?? null) : null);

// ---- Variables: {{name}} and {{name|fallback}}. Bounded parts that cannot match the same text, so matching stays linear.

const VARIABLE = /\{\{ {0,3}([A-Za-z][A-Za-z0-9_]{0,39}) {0,3}(?:\|([^{}]{0,200}))?\}\}/g;
export type Variable = { name: string; fallback?: string };

/** Literal text and variables, in order. */
export function parts(text: string): (string | Variable)[] {
  const out: (string | Variable)[] = [];
  let from = 0;
  for (const m of text.matchAll(VARIABLE)) {
    if (m.index > from) out.push(text.slice(from, m.index));
    out.push({ name: m[1], fallback: m[2]?.trim() || undefined });
    from = m.index + m[0].length;
  }
  if (from < text.length) out.push(text.slice(from));
  return out;
}
export const variablesIn = (text: string) => parts(text).filter((p): p is Variable => typeof p !== "string");

/** The variable that is the whole of a link, so that its value chooses where readers go. */
export function wholeLink(href: string): string | null {
  const [only, more] = parts(href);
  return only !== undefined && typeof only !== "string" && more === undefined ? only.name : null;
}

/** A link that may stand in a message: https, mail, phone, or one variable that holds a whole link. */
export function isLinkAllowed(href: string): boolean {
  if (href.length > 2000 || /[\p{Cc}\s"'<>\\]/u.test(href.replace(VARIABLE, ""))) return false;
  const pieces = parts(href);
  if (pieces.length === 1 && typeof pieces[0] !== "string") return !pieces[0].fallback || isLinkAllowed(pieces[0].fallback);
  const [first] = pieces;
  if (typeof first !== "string") return false;
  // The address and the number are always written out: a value may only fill the subject or the text of a mail.
  if (/^tel:/i.test(first)) return /^tel:\+?[0-9().-]{3,30}$/i.test(href);
  if (/^mailto:/i.test(first)) {
    if (!/^mailto:[^@?&{}]+@[^@?&{}]+\.[^@?&{}]+(\?.*)?$/i.test(first) || (pieces.length > 1 && !first.includes("?"))) return false;
    // All after the first "?": a second one does not start anything new.
    return [...new URLSearchParams(/\?(.*)$/.exec(href)?.[1]).keys()].every((key) => key === "subject" || key === "body");
  }
  // Whoever fills a variable must not choose the site: the host stands before the first one.
  if (pieces.length > 1 && !/^https:\/\/[^/?#]+[/?#]/i.test(first)) return false;
  try {
    const url = new URL(pieces.map((p) => (typeof p === "string" ? p : "x")).join(""));
    return url.protocol === "https:" && !url.username && !url.password && url.hostname.includes(".");
  } catch {
    return false;
  }
}

// ---- Documents

const BLOCKS = new Set(["paragraph", "heading", "bulletList", "orderedList", "blockquote", "horizontalRule", "image", "button", "columns", "panel"]);
const INLINE = new Set(["text", "hardBreak"]);
const PLAIN_MARKS = new Set(["bold", "italic", "underline", "strike"]);
/** Which children an element takes; null: none. */
const CHILDREN: Record<string, Set<string> | null> = {
  doc: BLOCKS,
  paragraph: INLINE,
  heading: INLINE,
  button: INLINE,
  bulletList: new Set(["listItem"]),
  orderedList: new Set(["listItem"]),
  listItem: new Set(["paragraph", "bulletList", "orderedList"]),
  blockquote: BLOCKS,
  panel: BLOCKS,
  columns: new Set(["column"]),
  // No columns inside columns: they would not fit a phone.
  column: new Set([...BLOCKS].filter((b) => b !== "columns")),
  horizontalRule: null,
  image: null,
  hardBreak: null,
  text: null,
};
const ALIGNED = new Set(["paragraph", "heading", "image", "button"]);

type Raw = { type?: unknown; attrs?: Record<string, unknown> | null; marks?: unknown; text?: unknown; content?: unknown };
class Refused extends Error {}
const refuse = (why: string): never => {
  throw new Refused(why);
};
const whole = (value: unknown, min: number, max: number, fallback: number) => (typeof value === "number" && Number.isInteger(value) && value >= min && value <= max ? value : fallback);
/** NUL and the like have no place in a message; tabs and line breaks inside text are spaces in HTML. */
const plain = (text: string) => text.replace(/[\p{Cc}\u2028\u2029]/gu, " ").toWellFormed();

function cleanMarks(raw: unknown): Mark[] {
  if (!Array.isArray(raw)) return [];
  const marks: Mark[] = [];
  for (const mark of raw as Raw[]) {
    if (typeof mark?.type !== "string" || marks.some((m) => m.type === mark.type)) continue;
    if (PLAIN_MARKS.has(mark.type)) marks.push({ type: mark.type } as Mark);
    else if (mark.type === "link") {
      const href = String(mark.attrs?.href ?? "").trim().toWellFormed();
      if (!isLinkAllowed(href)) refuse("link_invalid");
      marks.push({ type: "link", attrs: { href } });
    }
  }
  return marks;
}

function clean(raw: Raw, depth: number, count: { nodes: number }): MailNode {
  const type = String(raw?.type);
  if (++count.nodes > MAX_NODES || depth > MAX_DEPTH) refuse("content_too_large");
  if (!Object.hasOwn(CHILDREN, type)) refuse("content_invalid");
  const attrs: Record<string, string | number> = {};
  const given = raw.attrs ?? {};
  if (ALIGNED.has(type) && (given.align === "center" || given.align === "right")) attrs.align = given.align;
  if (type === "heading") attrs.level = whole(given.level, 1, 3, 2);
  if (type === "orderedList") attrs.start = whole(given.start, 1, 10_000, 1);
  if (type === "text") {
    if (typeof raw.text !== "string" || !raw.text) return refuse("content_invalid");
    const marks = cleanMarks(raw.marks);
    return { type, text: plain(raw.text), ...(marks.length > 0 && { marks }) };
  }
  if (type === "image") {
    if (!imageId(given.src)) refuse("image_invalid");
    attrs.src = String(given.src);
    attrs.alt = plain(String(given.alt ?? "").slice(0, 200));
    attrs.width = whole(given.width, 40, MAX_IMAGE_WIDTH, MAX_IMAGE_WIDTH);
  }
  if (type === "button" || (type === "image" && given.href)) {
    const href = String(given.href ?? "").trim().toWellFormed();
    if (!isLinkAllowed(href)) refuse("link_invalid");
    attrs.href = href;
  }
  const allowed = CHILDREN[type];
  const children = allowed && Array.isArray(raw.content) ? (raw.content as Raw[]).map((child) => (allowed.has(String(child?.type)) ? clean(child, depth + 1, count) : refuse("content_invalid"))) : [];
  if (type === "columns" && (children.length < 2 || children.length > 3)) refuse("content_invalid");
  return { type, ...(Object.keys(attrs).length > 0 && { attrs }), ...(children.length > 0 && { content: children }) };
}

/** A document rebuilt from known elements only, or why it cannot be saved. */
export function cleanDoc(raw: unknown): { ok: true; doc: MailNode } | { ok: false; error: string } {
  try {
    if (JSON.stringify(raw)?.length > MAX_DOC_BYTES) return { ok: false, error: "content_too_large" };
    if ((raw as Raw)?.type !== "doc") return { ok: false, error: "content_invalid" };
    const doc = clean(raw as Raw, 0, { nodes: 0 });
    return doc.content ? { ok: true, doc } : { ok: false, error: "content_empty" };
  } catch (error) {
    if (error instanceof Refused) return { ok: false, error: error.message };
    throw error;
  }
}

export function* nodes(node: MailNode): Generator<MailNode> {
  yield node;
  for (const child of node.content ?? []) yield* nodes(child);
}

/**
 * Every text and link of a message, for its variables. `links`: those that are a whole link; `hosts`: the sites that get
 * a value in their link. A variable cut in two by formatting is reported by its text.
 */
export function contentVariables(doc: MailNode, ...lines: string[]): { variables: Variable[]; links: string[]; hosts: string[]; broken: string[]; tooMany: boolean } {
  const variables = lines.flatMap(variablesIn);
  const links: string[] = [];
  const hosts: string[] = [];
  const address = (href: string) => {
    const inside = variablesIn(href);
    variables.push(...inside);
    const whole = wholeLink(href);
    if (whole) links.push(whole);
    else if (inside.length) hosts.push(/^(?:https:\/\/|mailto:[^@]+@)([^/?#]+)/i.exec(href)?.[1].toLowerCase() ?? "");
  };
  const broken = lines.filter((line) => /\{\{|\}\}/.test(line.replace(VARIABLE, "")));
  for (const node of nodes(doc)) {
    if (typeof node.attrs?.href === "string") address(node.attrs.href);
    for (const mark of node.marks ?? []) if (mark.type === "link") address(mark.attrs.href);
    if (node.text === undefined) continue;
    variables.push(...variablesIn(node.text));
    // Written out in the text, where mail programs make a link of it by themselves.
    for (const m of node.text.matchAll(/https?:\/\/([^\s/?#{}]{1,253})[^\s{}]{0,500}\{\{/gi)) hosts.push(m[1].toLowerCase());
    if (/\{\{|\}\}/.test(node.text.replace(VARIABLE, ""))) broken.push(node.text.slice(0, 80));
  }
  return { variables, links, hosts, broken, tooMany: variables.length > MAX_VARIABLES };
}

/** The library images a message shows. */
export const imagesOf = (doc: MailNode) => [...new Set([...nodes(doc)].map((n) => (n.type === "image" ? imageId(n.attrs?.src) : null)).filter((id) => id !== null))];

/** Every place readers can be led to: hosts of links (also of one kept for a missing value) and mail addresses, phone numbers, and what a mail program makes a link of in the text: addresses with or without "https://". */
export function placesLedTo(doc: MailNode): Set<string> {
  const places = new Set<string>();
  const find = (text: unknown, pattern: RegExp) => {
    if (typeof text === "string") for (const m of text.matchAll(pattern)) places.add((m[1] ?? m[2]).toLowerCase());
  };
  const written = /(?:https?:\/\/|mailto:[^@\s]{1,64}@)([^\s/?#{}|]{1,253})|(www\.[^\s/?#{}|]{1,253}|tel:[+\d]{1,20})/gi;
  for (const node of nodes(doc)) {
    find(node.attrs?.href, written);
    for (const mark of node.marks ?? []) if (mark.type === "link") find(mark.attrs.href, written);
    // As one line: half of an address may be bold.
    const text = (node.content ?? []).map((child) => child.text ?? " ").join("");
    find(text, written);
    find(text.replace(/(?:https?:\/\/|www\.)[^\s{}|]+/gi, " "), /(?:[^\s@]{1,64}@)?((?:[\p{L}\d-]{1,63}\.){1,8}\p{L}{2,24})(?![\p{L}\d])(?:\/\S*)?/gu);
  }
  return places;
}
