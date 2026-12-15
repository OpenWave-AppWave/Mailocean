"use client";

import { useTranslations } from "next-intl";
import { useMemo, useState, useTransition } from "react";
import { FormMessage } from "@/components/form-message";
import { MediaThumb } from "@/components/media-thumb";
import { NativeSelect } from "@/components/native-select";
import { Textarea } from "@/components/textarea";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { checkTemplate } from "@/lib/template";
import { saveValueMessageAction } from "../actions";

type Option = { id: string; name: string; alt: string | null };

/** The message offered after "not interested" or "not now": a template, an optional meme and PDF. */
export function ValueMessage({
  campaignId,
  initial,
  known,
  images,
  pdfs,
}: {
  campaignId: string;
  initial: { body: string; imageId: string | null; attachmentId: string | null };
  known: string[];
  images: Option[];
  pdfs: Option[];
}) {
  const t = useTranslations();
  const [value, setValue] = useState(initial);
  // A message saved elsewhere (an AI draft) shows up here unless the member is editing this one.
  const [seen, setSeen] = useState(initial);
  const same = (a: typeof initial, b: typeof initial) => a.body === b.body && a.imageId === b.imageId && a.attachmentId === b.attachmentId;
  if (!same(seen, initial)) {
    setSeen(initial);
    if (same(value, seen)) setValue(initial);
  }
  const [message, setMessage] = useState<{ error?: string; success?: string }>({});
  const [pending, start] = useTransition();
  const knownSet = useMemo(() => new Set(known), [known]);
  const issues = checkTemplate(value.body, knownSet).issues;
  const issueText = issues
    .map((i) => (i.code === "unknown_variable" ? t("campaigns.sequence.issues.unknown_variable", { name: i.name }) : t(`campaigns.sequence.issues.${i.code}`)))
    .join(" ");
  const save = () =>
    start(async () => {
      setMessage({});
      const result = await saveValueMessageAction(campaignId, value);
      setMessage(result.ok ? { success: t(value.body.trim() ? "campaigns.value.saved" : "campaigns.value.off") } : { error: t(`campaigns.errors.${result.error}`) });
    });

  return (
    <div className="grid gap-4">
      <p className="text-sm text-text-secondary">{t("campaigns.value.intro")}</p>
      <Textarea
        id="value-body"
        label={t("campaigns.value.body")}
        help={t("campaigns.value.bodyHelp")}
        error={issues.length ? issueText : undefined}
        rows={7}
        maxLength={10_000}
        value={value.body}
        onChange={(e) => setValue({ ...value, body: e.target.value })}
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="grid content-start gap-1.5">
          <Label htmlFor="value-image">{t("campaigns.value.image")}</Label>
          <NativeSelect id="value-image" value={value.imageId ?? ""} onChange={(e) => setValue({ ...value, imageId: e.target.value || null })}>
            <option value="">{t("campaigns.sequence.noMeme")}</option>
            {images.map((i) => (
              <option key={i.id} value={i.id}>
                {i.name}
              </option>
            ))}
          </NativeSelect>
          {value.imageId && <MediaThumb key={value.imageId} id={value.imageId} alt={images.find((i) => i.id === value.imageId)?.alt ?? ""} size={120} className="mt-1 animate-pop" />}
        </div>
        <div className="grid content-start gap-1.5">
          <Label htmlFor="value-pdf">{t("campaigns.value.pdf")}</Label>
          <NativeSelect id="value-pdf" value={value.attachmentId ?? ""} onChange={(e) => setValue({ ...value, attachmentId: e.target.value || null })}>
            <option value="">{t("campaigns.value.noPdf")}</option>
            {pdfs.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </NativeSelect>
        </div>
      </div>
      {images.length + pdfs.length === 0 && <p className="text-xs text-muted-foreground">{t("campaigns.sequence.memeEmpty")}</p>}
      <div className="flex flex-wrap items-center gap-3">
        <Button pending={pending} type="button" onClick={save}>
          {pending ? t("common.saving") : t("campaigns.value.save")}
        </Button>
        <FormMessage error={message.error} success={message.success} />
      </div>
    </div>
  );
}
