"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { getLocale } from "next-intl/server";
import { z } from "zod";
import { withoutQueryValues } from "@/lib/db";
import { addMedia, deleteMedia, describeMedia } from "@/lib/media";
import { PDF_LIMIT } from "@/lib/media-file";
import { allow } from "@/lib/rate-limit";
import { requireMember } from "@/lib/session";

const refresh = () => revalidatePath("/campaigns", "layout");

/** One file per call; the bytes are checked on the server whatever the browser claimed. */
export async function uploadMediaAction(_state: unknown, form: FormData) {
  const { user } = await requireMember();
  const file = form.get("file");
  const alt = z.string().max(500).safeParse(form.get("alt") ?? "");
  if (!(file instanceof File) || file.size === 0 || !alt.success) return { ok: false, error: "unsupported_file" } as const;
  if (file.size > PDF_LIMIT) return { ok: false, error: "file_too_large" } as const;
  if (!allow(`media-upload:${user.id}`, 30, 60 * 60 * 1000)) return { ok: false, error: "rate_limited" } as const;
  const result = await withoutQueryValues(addMedia(user.id, { name: file.name, alt: alt.data, bytes: Buffer.from(await file.arrayBuffer()) }));
  if (!result.ok) return result;
  refresh();
  // The AI description (for picking memes in drafts) is written after the response; without a key nothing is sent.
  const language = (await getLocale()) === "en" ? "en" : "pl";
  after(async () => {
    try {
      await describeMedia(result.id, language);
    } catch (error) {
      console.error(`media describe: failed (${error instanceof Error ? error.name : "unknown"})`);
    }
  });
  return result;
}

/** Writes an image's AI description again (or for the first time, e.g. after the key was added). */
export async function describeMediaAction(id: string) {
  const { user } = await requireMember();
  if (!z.uuid().safeParse(id).success) return { ok: false, error: "not_found" } as const;
  // Each description is a paid vision call.
  if (!allow(`media-describe:${user.id}`, 30, 60 * 60 * 1000)) return { ok: false, error: "rate_limited" } as const;
  const result = await withoutQueryValues(describeMedia(id, (await getLocale()) === "en" ? "en" : "pl"));
  if (result.ok) refresh();
  return result;
}

export async function deleteMediaAction(id: string) {
  await requireMember();
  if (!z.uuid().safeParse(id).success) return { ok: false, error: "not_found" } as const;
  const result = await deleteMedia(id);
  refresh();
  return result;
}
