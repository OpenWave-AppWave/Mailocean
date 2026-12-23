"use client";

import { useTranslations } from "next-intl";
import { useDeferredValue, useMemo, useState } from "react";
import type { MailStream } from "@/db/schema";
import { SegmentedControl } from "@/components/segmented-control";
import type { MailNode } from "@/lib/mailing/content";
import { fill, type RenderBrand, renderMail, UNSUBSCRIBE } from "@/lib/mailing/render";

const WIDTHS = { computer: 680, phone: 375 } as const;

/**
 * The very HTML that will be sent, with example values. The frame runs no scripts and opens no links; it shares our
 * origin only so that pictures of the library, which need a session, load.
 */
export function MailPreview({ content, brand, stream, examples }: { content: { subject: string; preheader: string; doc: MailNode }; brand: RenderBrand; stream: MailStream; examples: Record<string, string> }) {
  const t = useTranslations("marketing.preview");
  const [width, setWidth] = useState<keyof typeof WIDTHS>("computer");
  // Typing stays quick; the picture follows.
  const shown = useDeferredValue(content);
  const made = useMemo(() => {
    const values = new Map([...Object.entries(examples), [UNSUBSCRIBE, "https://example.com/unsubscribe"]]);
    const mail = renderMail({ ...shown, brand, stream, imageUrl: (id) => `/api/media/${id}` });
    return { html: fill(mail.html, values, "html").out, subject: fill(shown.subject, values, "text").out, preheader: fill(shown.preheader, values, "text").out };
  }, [shown, brand, stream, examples]);
  return (
    <section aria-labelledby="mail-preview" className="grid gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="mail-preview" className="text-base font-medium">
          {t("title")}
        </h2>
        <SegmentedControl label={t("width")} value={width} onValueChange={(value) => setWidth(value as keyof typeof WIDTHS)} items={(Object.keys(WIDTHS) as (keyof typeof WIDTHS)[]).map((value) => ({ value, label: t(value) }))} />
      </div>
      <p className="text-sm [overflow-wrap:anywhere]">
        <span className="font-medium">{made.subject || t("noSubject")}</span> <span className="text-text-secondary">{made.preheader}</span>
      </p>
      <iframe title={t("frame")} sandbox="allow-same-origin" srcDoc={made.html} className="h-[42rem] w-full max-w-full bg-white shadow-[inset_0_0_0_1px_var(--border)] [color-scheme:light]" style={{ maxWidth: WIDTHS[width] }} />
    </section>
  );
}
