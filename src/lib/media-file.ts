/**
 * Uploaded files for campaign messages (feature 020): the type comes from the bytes, never from the
 * browser; JPEG and PNG lose their metadata (EXIF can carry GPS positions and camera serials).
 */

export const IMAGE_LIMIT = 500 * 1024;
export const PDF_LIMIT = 2 * 1024 * 1024;
// Bigger than any meme needs; larger images only make recipients' mail apps work hard.
const MAX_SIDE = 4096;

type Kind = { kind: "image" | "pdf"; contentType: string; ext: string };

export type InspectedFile =
  | { ok: true; kind: "image" | "pdf"; contentType: string; ext: string; width: number | null; height: number | null; data: Buffer }
  | { ok: false; error: "unsupported_file" | "file_too_large" | "invalid_file" | "image_too_large" };

function sniff(b: Buffer): Kind | null {
  if (b.length >= 8 && b.readUInt32BE(0) === 0x89504e47 && b.readUInt32BE(4) === 0x0d0a1a0a) return { kind: "image", contentType: "image/png", ext: "png" };
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { kind: "image", contentType: "image/jpeg", ext: "jpg" };
  if (b.length >= 10 && ["GIF87a", "GIF89a"].includes(b.toString("latin1", 0, 6))) return { kind: "image", contentType: "image/gif", ext: "gif" };
  if (b.length >= 5 && b.toString("latin1", 0, 5) === "%PDF-") return { kind: "pdf", contentType: "application/pdf", ext: "pdf" };
  return null;
}

type Image = { width: number; height: number; data: Buffer };

/** The end of the image data: the first EOI after the scan (stuffed FF00 and restart markers cannot be EOI). */
function endOfImage(b: Buffer, from: number) {
  for (let i = from; i + 1 < b.length; i++) if (b[i] === 0xff && b[i + 1] === 0xd9) return i + 2;
  return -1;
}

const startsWith = (b: Buffer, at: number, text: string) => b.toString("latin1", at, at + text.length) === text;

/**
 * Copies the JPEG without EXIF/XMP (APP1), other application segments, comments and anything after the end of
 * the image (phone trailers, motion-photo videos); keeps JFIF, ICC profiles and the Adobe colour marker.
 */
function cleanJpeg(b: Buffer): Image | null {
  const out = [b.subarray(0, 2)];
  let size: { width: number; height: number } | null = null;
  let i = 2;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1];
    if (marker === 0xff) {
      i++;
      continue;
    }
    const length = b.readUInt16BE(i + 2);
    if (length < 2 || i + 2 + length > b.length) return null;
    // Start of frame (not DHT, JPG or DAC): height, then width.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker) && length >= 7) size = { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
    // Start of scan: the image data follows up to the end-of-image marker; nothing after it is kept.
    if (marker === 0xda) {
      const end = endOfImage(b, i + 2 + length);
      return size && end > 0 ? { ...size, data: Buffer.concat([...out, b.subarray(i, end)]) } : null;
    }
    const keep =
      (marker >= 0xe0 && marker <= 0xef
        ? (marker === 0xe0 && startsWith(b, i + 4, "JFIF")) || (marker === 0xe2 && startsWith(b, i + 4, "ICC_PROFILE\0")) || (marker === 0xee && startsWith(b, i + 4, "Adobe"))
        : marker !== 0xfe);
    if (keep) out.push(b.subarray(i, i + 2 + length));
    i += 2 + length;
  }
  return null;
}

// Image data and how to show it (including animation); text, EXIF, time and unknown chunks go.
const PNG_KEEP = ["IHDR", "PLTE", "IDAT", "IEND", "tRNS", "gAMA", "cHRM", "sRGB", "iCCP", "sBIT", "pHYs", "bKGD", "acTL", "fcTL", "fdAT"];

/** Copies the PNG with only the chunks it needs to be shown. */
function cleanPng(b: Buffer): Image | null {
  if (b.length < 33 || b.toString("latin1", 12, 16) !== "IHDR") return null;
  const out = [b.subarray(0, 8)];
  let i = 8;
  while (i + 12 <= b.length) {
    const end = i + 12 + b.readUInt32BE(i);
    if (end > b.length) return null;
    const type = b.toString("latin1", i + 4, i + 8);
    if (PNG_KEEP.includes(type)) out.push(b.subarray(i, end));
    if (type === "IEND") return { width: b.readUInt32BE(16), height: b.readUInt32BE(20), data: Buffer.concat(out) };
    i = end;
  }
  return null;
}

/** End of a run of GIF data sub-blocks starting at `i` (each: length byte, data; a zero length ends it). */
function subBlocks(b: Buffer, i: number) {
  while (i < b.length && b[i] !== 0) i += b[i] + 1;
  return i < b.length ? i + 1 : -1;
}

/** Copies the GIF without comments and application blocks other than the looping one. */
function cleanGif(b: Buffer): Image | null {
  const flags = b[10];
  let i = 13 + (flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0);
  const out = [b.subarray(0, i)];
  while (i < b.length) {
    const start = i;
    if (b[i] === 0x3b) return { width: b.readUInt16LE(6), height: b.readUInt16LE(8), data: Buffer.concat([...out, b.subarray(i, i + 1)]) };
    if (b[i] === 0x2c) {
      const local = b[i + 9];
      i = subBlocks(b, i + 10 + (local & 0x80 ? 3 * 2 ** ((local & 7) + 1) : 0) + 1);
      if (i < 0) return null;
      out.push(b.subarray(start, i));
    } else if (b[i] === 0x21) {
      const label = b[i + 1];
      i = subBlocks(b, i + 2);
      if (i < 0) return null;
      const loop = label === 0xff && (startsWith(b, start + 3, "NETSCAPE2.0") || startsWith(b, start + 3, "ANIMEXTS1.0"));
      if (label !== 0xfe && (label !== 0xff || loop)) out.push(b.subarray(start, i));
    } else return null;
  }
  return null;
}

export function inspectFile(bytes: Buffer): InspectedFile {
  const type = sniff(bytes);
  if (!type) return { ok: false, error: "unsupported_file" };
  if (bytes.length > (type.kind === "pdf" ? PDF_LIMIT : IMAGE_LIMIT)) return { ok: false, error: "file_too_large" };
  if (type.kind === "pdf") return { ok: true, ...type, width: null, height: null, data: bytes };
  const image = type.ext === "png" ? cleanPng(bytes) : type.ext === "jpg" ? cleanJpeg(bytes) : cleanGif(bytes);
  if (!image || image.width < 1 || image.height < 1) return { ok: false, error: "invalid_file" };
  if (image.width > MAX_SIDE || image.height > MAX_SIDE) return { ok: false, error: "image_too_large" };
  return { ok: true, ...type, ...image };
}

/** A file name safe for a MIME header and a download: no path, controls, quotes or bidi tricks; our extension. */
export function safeFileName(name: string, ext: string) {
  const base = (name.split(/[\\/]/).pop() ?? "")
    .replace(/\.[^.]*$/, "")
    .replace(/[\u0000-\u001f\u007f\u0085\u2028\u2029\u202a-\u202e\u2066-\u2069"<>:*?|;]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return `${base || "file"}.${ext}`;
}

/** Width and height for an inline image: at most 480 px wide, keeping the proportions. */
export function displaySize(width: number | null, height: number | null) {
  if (!width || !height) return null;
  const w = Math.min(width, 480);
  return { width: w, height: Math.round((height * w) / width) };
}
