import type { BrandLook, MailStream } from "@/db/schema";
import { BRAND_FONTS, contrast } from "./brand-look";
import { imageId, type MailNode, type Mark, parts, type Variable } from "./content";

// A document as the HTML mail programs show alike: tables, inline styles, 600 px. Made once, when a message is saved;
// variables stay in it as marked places and are filled per recipient (`fill`), each escaped for where it stands.

export type RenderBrand = { name: string; look: BrandLook; logo: { id: string; alt: string } | null; website: string | null; company: string | null; address: string | null; locale: "pl" | "en" };
type Input = { doc: MailNode; subject: string; preheader: string; brand: RenderBrand; stream: MailStream; /** Where readers, or a preview, load a library picture. */ imageUrl: (id: string) => string; /** The number of a link whose clicks are counted. */ track?: (url: string) => number };

const TEXTS = {
  pl: { unsubscribe: "Wypisz mnie", why: "Dostajesz tę wiadomość, bo zapisałeś(-aś) się na nasz newsletter." },
  en: { unsubscribe: "Unsubscribe", why: "You get this message because you signed up for our newsletter." },
} as const;
/** Filled by the sender, never by a value from outside. */
export const UNSUBSCRIBE = "unsubscribeUrl";
export const CONFIRM = "confirmUrl";
/** Links we make ourselves, to our own address; no template may declare a value with such a name. */
const OWN_LINKS: readonly string[] = [UNSUBSCRIBE, CONFIRM];
/** The place of a counted link: every reader has one of their own. */
export const clickPlace = (position: number) => `click_${position}`;
export const isOwnLink = (name: string) => OWN_LINKS.includes(name) || /^click_\d+$/.test(name);

/** Braces too: written out by somebody, they must not become a place for a value. */
const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/\{/g, "&#123;").replace(/\}/g, "&#125;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

// ---- Places for values. `{{name}}` stands in text, `{{%name}}` inside a link's address, `{{@name}}` is a whole link.

const place = (kind: "" | "%" | "@", { name, fallback }: Variable, encode: (s: string) => string) => `{{${kind}${name}${fallback ? `|${encode(fallback)}` : ""}}}`;
const inText = (text: string) => parts(text).map((p) => (typeof p === "string" ? escape(p) : place("", p, escape))).join("");
function inLink(href: string) {
  const pieces = parts(href);
  if (pieces.length === 1 && typeof pieces[0] !== "string") return place("@", pieces[0], escape);
  return pieces.map((p) => (typeof p === "string" ? escape(p) : place("%", p, encodeURIComponent))).join("");
}

const PLACE = /\{\{([%@]?) {0,3}([A-Za-z][A-Za-z0-9_]{0,39}) {0,3}(?:\|([^{}]{0,2000}))?\}\}/g;
/** The names of all places in a made message. */
export const placesIn = (made: string) => new Set([...made.matchAll(PLACE)].map((m) => m[2]));

/** No mail program shows more, and many values in many places must not fill the memory. */
const MAX_FILLED = 1_500_000;

/**
 * Puts one recipient's values into the made HTML or text. `missing`: variables without a usable value and without a
 * fallback; `tooLarge`: the values make the message longer than any may be.
 */
export function fill(made: string, values: ReadonlyMap<string, string>, format: "html" | "text") {
  const missing = new Set<string>();
  let size = made.length;
  const out = made.replace(PLACE, (_, kind: string, name: string, fallback?: string) => {
    if (size > MAX_FILLED) return "";
    const value = values.get(name)?.trim().toWellFormed();
    if (!value) {
      if (fallback === undefined) missing.add(name);
      return fallback ?? "";
    }
    // Checked where values come in as well; here so that no value can ever become a script link.
    if (kind === "@" && !isOwnLink(name) && !/^https:\/\//i.test(value)) {
      missing.add(name);
      return "";
    }
    const encoded = kind === "%" ? encodeURIComponent(value) : value;
    const ready = format === "html" ? escape(encoded) : encoded;
    size += ready.length;
    return ready;
  });
  return { out, missing: [...missing], tooLarge: size > MAX_FILLED };
}

// ---- HTML

const WIDTH = 600;
const attrs = (node: MailNode) => (node.attrs ?? {}) as { align?: string; level?: number; start?: number; src?: string; alt?: string; width?: number; href?: string };
const align = (node: MailNode) => (attrs(node).align ? `text-align:${attrs(node).align};` : "");

function html({ doc, subject, preheader, brand, stream, imageUrl, track }: Input) {
  const { look } = brand;
  // One with a value in it leads everyone somewhere else, so it stays as it is.
  const linked = (href: string) => (track && /^https?:\/\//i.test(href) && parts(href).every((p) => typeof p === "string") ? `{{@${clickPlace(track(href))}}}` : inLink(href));
  const font = `font-family:${escape(BRAND_FONTS[look.font as keyof typeof BRAND_FONTS] ?? BRAND_FONTS.sans).replace(/&#39;/g, "'")}`;
  const body = `${font};font-size:16px;line-height:1.6;color:${look.text}`;
  const HEADINGS = { 1: "font-size:28px;line-height:1.25", 2: "font-size:21px;line-height:1.3", 3: "font-size:17px;line-height:1.4" } as const;

  const mark = (inner: string, m: Mark) => {
    if (m.type === "link") return `<a href="${linked(m.attrs.href)}" style="color:${look.accent};text-decoration:underline">${inner}</a>`;
    if (m.type === "bold") return `<strong>${inner}</strong>`;
    if (m.type === "italic") return `<em>${inner}</em>`;
    return `<span style="text-decoration:${m.type === "strike" ? "line-through" : "underline"}">${inner}</span>`;
  };
  const inline = (list: MailNode[] = []) => list.map((n) => (n.type === "hardBreak" ? "<br>" : (n.marks ?? []).reduce(mark, inText(n.text ?? "")))).join("");
  const blocks = (list: MailNode[] = [], room = WIDTH - 80): string => list.map((n) => block(n, room)).join("\n");

  function block(node: MailNode, room: number): string {
    const a = attrs(node);
    switch (node.type) {
      case "paragraph":
        // An empty paragraph is the space somebody left on purpose.
        return `<p style="margin:0 0 16px;${align(node)}${body}">${inline(node.content) || "&nbsp;"}</p>`;
      case "heading": {
        const level = (a.level ?? 2) as 1 | 2 | 3;
        return `<h${level} style="margin:${level === 2 ? "8px" : "0"} 0 12px;${align(node)}${font};${HEADINGS[level]};font-weight:bold;color:${look.text}">${inline(node.content)}</h${level}>`;
      }
      case "bulletList":
      case "orderedList": {
        const tag = node.type === "bulletList" ? "ul" : "ol";
        return `<${tag}${tag === "ol" && a.start !== 1 ? ` start="${a.start}"` : ""} style="margin:0 0 16px;padding:0 0 0 24px;${body}">${(node.content ?? []).map((item) => `<li style="margin:0 0 6px">${(item.content ?? []).map((c) => (c.type === "paragraph" ? `${inline(c.content)}` : block(c, room))).join("<br>")}</li>`).join("")}</${tag}>`;
      }
      case "blockquote":
        return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 16px"><tr><td style="border-left:3px solid ${look.accent};padding:4px 0 0 16px">${blocks(node.content, room - 19)}</td></tr></table>`;
      case "panel":
        return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 16px"><tr><td bgcolor="${look.background}" style="background:${look.background};border-radius:${look.radius}px;padding:20px 20px 4px">${blocks(node.content, room - 40)}</td></tr></table>`;
      case "horizontalRule":
        return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:8px 0 24px"><tr><td height="1" style="height:1px;font-size:0;line-height:0;background:${look.text};opacity:.15">&nbsp;</td></tr></table>`;
      case "image": {
        const width = Math.min(a.width ?? room, room);
        const img = `<img src="${escape(imageUrl(imageId(a.src) ?? ""))}" alt="${escape(a.alt ?? "")}" width="${width}" style="display:inline-block;width:${width}px;max-width:100%;height:auto;border:0;border-radius:${look.radius}px">`;
        return `<div style="margin:0 0 16px;${align(node)}${font};font-size:14px;color:${look.text}">${a.href ? `<a href="${linked(a.href)}">${img}</a>` : img}</div>`;
      }
      case "button": {
        // The colour is on the cell and the padding on the link: Outlook ignores one of them on either.
        const label = inline(node.content);
        return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:4px 0 20px"><tr><td align="${a.align ?? "left"}"><table role="presentation" cellpadding="0" cellspacing="0"><tr><td bgcolor="${look.accent}" style="background:${look.accent};border-radius:${look.radius}px"><a href="${linked(a.href ?? "")}" style="display:inline-block;padding:13px 26px;${font};font-size:16px;line-height:1.25;font-weight:bold;color:${look.buttonText};text-decoration:none;border-radius:${look.radius}px">${label}</a></td></tr></table></td></tr></table>`;
      }
      case "columns": {
        const columns = node.content ?? [];
        const width = Math.floor((room - (columns.length - 1) * 20) / columns.length);
        return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 4px"><tr>${columns.map((c, i) => `<td class="mo-col" width="${width}" valign="top" style="width:${width}px;padding:0 ${i < columns.length - 1 ? 20 : 0}px 0 0;vertical-align:top">${blocks(c.content, width)}</td>`).join("")}</tr></table>`;
      }
      default:
        return "";
    }
  }

  const home = brand.website && /^https:\/\//.test(brand.website) ? brand.website : null;
  const mast = brand.logo
    ? `<img src="${escape(imageUrl(brand.logo.id))}" alt="${escape(brand.logo.alt || brand.name)}" height="40" style="display:block;height:40px;width:auto;max-width:240px;border:0;${font};font-size:18px;font-weight:bold;color:${look.text}">`
    : `<span style="${font};font-size:18px;font-weight:bold;color:${look.text}">${escape(brand.name)}</span>`;
  const small = `margin:0 0 8px;${font};font-size:12px;line-height:1.5;color:${footerInk(look)}`;
  const t = TEXTS[brand.locale];
  const footer = [
    stream === "marketing" && `<p style="${small}">${t.why} <a href="{{@${UNSUBSCRIBE}}}" style="color:${footerInk(look)};text-decoration:underline">${t.unsubscribe}</a></p>`,
    (brand.company || brand.address) && `<p style="${small}">${[brand.company, ...(brand.address ?? "").split(/\r?\n/)].filter(Boolean).map((line) => escape(line as string)).join("<br>")}</p>`,
  ].filter(Boolean);

  return `<!doctype html>
<html lang="${brand.locale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<meta name="x-apple-disable-message-reformatting">
<title>${inText(subject)}</title>
<style>
@media (max-width:480px) {
  .mo-col { display:block !important; width:100% !important; padding-right:0 !important; box-sizing:border-box; }
  .mo-pad { padding-left:22px !important; padding-right:22px !important; }
}
</style>
</head>
<body style="margin:0;padding:0;background:${look.background}">
${preheader ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0">${inText(preheader)}</div>\n` : ""}<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${look.background}" style="background:${look.background}">
<tr><td align="center" style="padding:28px 12px">
<table role="presentation" width="${WIDTH}" cellpadding="0" cellspacing="0" style="width:100%;max-width:${WIDTH}px">
<tr><td class="mo-pad" bgcolor="${look.surface}" style="background:${look.surface};border-radius:${look.radius}px;padding:32px 40px 20px;text-align:left">
<div style="margin:0 0 24px">${home ? `<a href="${linked(home)}" style="text-decoration:none">${mast}</a>` : mast}</div>
${blocks(doc.content)}
</td></tr>
${footer.length ? `<tr><td class="mo-pad" style="padding:20px 40px 0;text-align:left">${footer.join("\n")}</td></tr>\n` : ""}</table>
</td></tr>
</table>
</body>
</html>`;
}

/** Quiet but readable on the brand's background: its text colour, or plain dark or light when that would vanish there. */
const footerInk = (look: BrandLook) => (contrast(look.text, look.background) >= 4.5 ? look.text : contrast("#ffffff", look.background) >= 4.5 ? "#ffffff" : "#1f1f1f");

// ---- Plain text, for programs and people that do not show HTML

function text({ doc, brand, stream }: Input) {
  const link = (href: string) => {
    const pieces = parts(href);
    if (pieces.length === 1 && typeof pieces[0] !== "string") return place("@", pieces[0], (s) => s);
    return pieces.map((p) => (typeof p === "string" ? p : place("%", p, encodeURIComponent))).join("");
  };
  const inline = (list: MailNode[] = []) =>
    list
      .map((n) => {
        if (n.type === "hardBreak") return "\n";
        const to = n.marks?.find((m) => m.type === "link");
        const words = n.text ?? "";
        return to && to.type === "link" && to.attrs.href !== words ? `${words} (${link(to.attrs.href).replace(/^mailto:/i, "")})` : words;
      })
      .join("");
  const block = (node: MailNode): string => {
    const a = attrs(node);
    const inner = (sep = "\n\n") => (node.content ?? []).map(block).filter(Boolean).join(sep);
    switch (node.type) {
      case "paragraph":
      case "heading":
        return inline(node.content);
      case "button":
        return `${inline(node.content)}: ${link(a.href ?? "")}`;
      case "image":
        return [a.alt && `[${a.alt}]`, a.href && link(a.href)].filter(Boolean).join(" ");
      case "horizontalRule":
        return "----------";
      case "bulletList":
      case "orderedList":
        return (node.content ?? []).map((item, i) => `${node.type === "bulletList" ? "-" : `${(a.start ?? 1) + i}.`} ${(item.content ?? []).map(block).join("\n").replace(/\n/g, "\n  ")}`).join("\n");
      case "blockquote":
        return inner().replace(/^/gm, "> ");
      default:
        return inner();
    }
  };
  const t = TEXTS[brand.locale];
  const footer = [stream === "marketing" && `${t.why}\n${t.unsubscribe}: {{@${UNSUBSCRIBE}}}`, [brand.company, brand.address].filter(Boolean).join("\n").replace(/\{(?=\{)/g, "{ ")].filter(Boolean);
  return `${[...(doc.content ?? []).map(block).filter(Boolean), ...(footer.length ? ["--", ...footer] : [])].join("\n\n")}\n`;
}

export const renderMail = (input: Input) => ({ html: html(input), text: text(input) });
