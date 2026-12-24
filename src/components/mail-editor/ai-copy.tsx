"use client";

import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import type { MailStream } from "@/db/schema";
import { FormMessage } from "@/components/form-message";
import { Textarea } from "@/components/textarea";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { useErrorText } from "@/lib/error-text";
import type { MailNode } from "@/lib/mailing/content";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";

const TONES = ["direct", "formal", "casual"] as const;
type Words = { subject: string; preheader: string; doc: MailNode };

/** AI writes the words of the message on the screen. It stays unsaved, and one press brings the old words back. */
export function AiCopy({ brandId, kind, words, products, onChange }: { brandId: string; kind: MailStream; words: Words; products: { value: string; label: string }[]; onChange: (words: Words) => void }) {
  const t = useTranslations("marketing.copy");
  const errorText = useErrorText("marketing");
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [topic, setTopic] = useState("");
  const [product, setProduct] = useState("");
  const [tone, setTone] = useState<(typeof TONES)[number]>("casual");
  const [error, setError] = useState<string>();
  /** Words that came after the member had changed the message: they decide. */
  const [late, setLate] = useState<Words>();
  const [writing, start] = useLongTask();
  const latest = useRef(words);
  useEffect(() => {
    latest.current = words;
  });
  const isNow = (then: Words) => latest.current.doc === then.doc && latest.current.subject === then.subject && latest.current.preheader === then.preheader;
  const put = (made: Words) => {
    const before = latest.current;
    setLate(undefined);
    onChange(made);
    // Only while nobody changed the new words: the old ones would take that along.
    toast({ title: t("done"), undo: () => (isNow(made) ? onChange(before) : toast({ title: t("tooLate") })) });
  };
  if (!open)
    return (
      <Button type="button" variant="secondary" className="justify-self-start" onClick={() => setOpen(true)}>
        {t("open")}
      </Button>
    );
  return (
    <div role="group" aria-labelledby="copy-title" className="surface-panel grid gap-4 p-5">
      <div className="grid gap-1">
        <h3 id="copy-title" className="text-sm font-medium">
          {t("title")}
        </h3>
        <p className="max-w-prose text-sm text-text-secondary">{t("help")}</p>
      </div>
      <Textarea id="copy-topic" label={t("topic")} placeholder={t("topicExample")} maxLength={1000} autoFocus value={topic} onChange={(e) => setTopic(e.target.value)} />
      <div className="grid items-start gap-4 @md/main:grid-cols-2">
        {products.length > 0 && (
          <div className="grid gap-1.5">
            <Label htmlFor="copy-product">{t("product")}</Label>
            <Select id="copy-product" value={product || "none"} onValueChange={(chosen) => setProduct(chosen === "none" ? "" : chosen)} options={[{ value: "none", label: t("noProduct") }, ...products]} />
          </div>
        )}
        <div className="grid gap-1.5">
          <Label htmlFor="copy-tone">{t("tone")}</Label>
          <Select id="copy-tone" value={tone} onValueChange={(chosen) => setTone(chosen as typeof tone)} options={TONES.map((value) => ({ value, label: t(`tones.${value}`) }))} />
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          pending={writing}
          disabled={topic.trim().length < 3}
          onClick={() =>
            start(async () => {
              setError(undefined);
              setLate(undefined);
              const result = await runLong("writeCopy", brandId, { ...words, kind, topic, productId: product, tone });
              if (!result.ok) return setError(errorText(result.error));
              const made = { subject: result.subject, preheader: result.preheader, doc: result.doc };
              if (isNow(words)) put(made);
              else setLate(made);
            })
          }
        >
          {writing ? t("writing") : t("write")}
        </Button>
        <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
          {t("close")}
        </Button>
      </div>
      {late && (
        <div role="status" className="grid justify-items-start gap-2 text-sm">
          <p className="max-w-prose">{t("changedMeanwhile")}</p>
          <Button type="button" variant="secondary" onClick={() => put(late)}>
            {t("replace")}
          </Button>
        </div>
      )}
      <FormMessage error={error} />
    </div>
  );
}
