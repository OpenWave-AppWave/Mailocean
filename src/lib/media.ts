import { and, count, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { brand, campaign, campaignVariant, mailTemplateImage, MEDIA_KINDS, mediaAsset, newsletterImage } from "@/db/schema";
import { describeImage } from "@/lib/ai-draft";
import { toStorable } from "@/lib/contact-import";
import type { MessageImage, MailAttachment } from "@/lib/compose-message";
import { db } from "@/lib/db";
import { inspectFile, safeFileName } from "@/lib/media-file";
import type { AiOptions } from "@/lib/openai";
import type { Result } from "@/lib/team";

const MAX_ASSETS = 200;
export type MediaKind = (typeof MEDIA_KINDS)[number];

const usage = sql<number>`(
  (select count(*) from ${campaignVariant} where image_id = "media_asset"."id")
  + (select count(*) from ${campaign} where value_image_id = "media_asset"."id" or value_attachment_id = "media_asset"."id")
  + (select count(*) from ${brand} where logo_id = "media_asset"."id")
  + (select count(*) from ${mailTemplateImage} where media_id = "media_asset"."id")
  + (select count(*) from ${newsletterImage} where media_id = "media_asset"."id")
)::int`;

/** The library without the files themselves, newest first, with how many places use each item. */
export function listMedia() {
  return db
    .select({
      id: mediaAsset.id,
      kind: mediaAsset.kind,
      name: mediaAsset.name,
      alt: mediaAsset.alt,
      aiDescription: mediaAsset.aiDescription,
      size: mediaAsset.size,
      width: mediaAsset.width,
      height: mediaAsset.height,
      createdAt: mediaAsset.createdAt,
      usage,
    })
    .from(mediaAsset)
    .orderBy(desc(mediaAsset.createdAt));
}

/** Choices for pickers and AI drafts: images (memes, with their AI description) and PDFs. */
export async function mediaOptions() {
  const rows = await db
    .select({ id: mediaAsset.id, kind: mediaAsset.kind, name: mediaAsset.name, alt: mediaAsset.alt, aiDescription: mediaAsset.aiDescription })
    .from(mediaAsset)
    .orderBy(desc(mediaAsset.createdAt));
  return { images: rows.filter((r) => r.kind === "image"), pdfs: rows.filter((r) => r.kind === "pdf") };
}

/** Stores a checked file: images need alt text; the name becomes a safe file name with the real extension. */
export async function addMedia(actorId: string, input: { name: string; alt: string; bytes: Buffer }): Promise<Result<{ id: string }>> {
  const file = inspectFile(input.bytes);
  if (!file.ok) return file;
  const alt = toStorable(input.alt).replace(/\s+/g, " ").trim().slice(0, 200);
  if (file.kind === "image" && !alt) return { ok: false, error: "alt_required" };
  const [{ total }] = await db.select({ total: count() }).from(mediaAsset);
  if (total >= MAX_ASSETS) return { ok: false, error: "library_full" };
  const [row] = await db
    .insert(mediaAsset)
    .values({
      kind: file.kind,
      name: safeFileName(toStorable(input.name), file.ext),
      alt: file.kind === "image" ? alt : null,
      contentType: file.contentType,
      size: file.data.length,
      width: file.width,
      height: file.height,
      data: file.data,
      createdById: actorId,
    })
    .returning({ id: mediaAsset.id });
  return { ok: true, id: row.id };
}

/**
 * Asks a vision model what an image shows, its joke and which follow-ups it fits, and stores the answer for AI
 * drafts. Images only: a PDF's content is never sent.
 */
export async function describeMedia(id: string, language: "pl" | "en", options: AiOptions = {}): Promise<Result<{ description: string }>> {
  const [row] = await db
    .select({ name: mediaAsset.name, alt: mediaAsset.alt, contentType: mediaAsset.contentType, data: mediaAsset.data })
    .from(mediaAsset)
    .where(and(eq(mediaAsset.id, id), eq(mediaAsset.kind, "image")));
  if (!row) return { ok: false, error: "not_found" };
  const result = await describeImage(row, language, options);
  if (!result.ok) return result;
  const description = toStorable(result.description).trim();
  await db.update(mediaAsset).set({ aiDescription: description }).where(eq(mediaAsset.id, id));
  return { ok: true, description };
}

/** Items still used by a step or a campaign's value message stay (the foreign keys refuse it too). */
export async function deleteMedia(id: string): Promise<Result> {
  const [row] = await db.select({ id: mediaAsset.id, usage }).from(mediaAsset).where(eq(mediaAsset.id, id));
  if (!row) return { ok: false, error: "not_found" };
  if (row.usage > 0) return { ok: false, error: "media_in_use" };
  try {
    await db.delete(mediaAsset).where(eq(mediaAsset.id, id));
  } catch (error) {
    const e = error as { code?: string; cause?: { code?: string } };
    // Postgres 18 calls a refusal by "on delete restrict" 23001, older ones 23503.
    if (["23001", "23503"].includes(e.code ?? e.cause?.code ?? "")) return { ok: false, error: "media_in_use" };
    throw error;
  }
  return { ok: true };
}

/** One item with its file, for the members-only download route. */
export async function getMediaFile(id: string) {
  const [row] = await db.select({ kind: mediaAsset.kind, name: mediaAsset.name, contentType: mediaAsset.contentType, data: mediaAsset.data }).from(mediaAsset).where(eq(mediaAsset.id, id));
  return row ?? null;
}

/** An image placed in a brand's mail, for its readers (`/i/<id>`). */
export async function getPublicImage(id: string) {
  const [row] = await db
    .select({ contentType: mediaAsset.contentType, data: mediaAsset.data })
    .from(mediaAsset)
    .where(and(eq(mediaAsset.id, id), eq(mediaAsset.kind, "image"), isNotNull(mediaAsset.publicAt)));
  return row ?? null;
}

/** A library image ready to go inline into a message. */
export async function loadImage(id: string): Promise<MessageImage | null> {
  const [row] = await db.select().from(mediaAsset).where(and(eq(mediaAsset.id, id), eq(mediaAsset.kind, "image")));
  return row ? { name: row.name, alt: row.alt ?? "", contentType: row.contentType, data: row.data, width: row.width, height: row.height } : null;
}

/** A library PDF as a regular attachment. */
export async function loadAttachment(id: string): Promise<MailAttachment | null> {
  const [row] = await db.select().from(mediaAsset).where(and(eq(mediaAsset.id, id), eq(mediaAsset.kind, "pdf")));
  return row ? { filename: row.name, contentType: row.contentType, content: row.data } : null;
}

/** True when every id names an item of the kind. */
export async function mediaExists(ids: string[], kind: MediaKind) {
  const unique = [...new Set(ids)];
  if (!unique.length) return true;
  const [{ total }] = await db.select({ total: count() }).from(mediaAsset).where(and(inArray(mediaAsset.id, unique), eq(mediaAsset.kind, kind)));
  return total === unique.length;
}

/** Alt texts of images, for previews. */
export async function imageAlts(ids: string[]) {
  const unique = [...new Set(ids)];
  if (!unique.length) return new Map<string, string>();
  const rows = await db.select({ id: mediaAsset.id, alt: mediaAsset.alt }).from(mediaAsset).where(inArray(mediaAsset.id, unique));
  return new Map(rows.map((r) => [r.id, r.alt ?? ""]));
}
