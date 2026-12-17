"use client";

import { useErrorText } from "@/lib/error-text";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { FileText, Sparkles } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { FormMessage } from "@/components/form-message";
import { MediaThumb } from "@/components/media-thumb";
import { Textarea } from "@/components/textarea";
import { Button } from "@/components/ui/button";
import { dismissValueAction } from "../actions";

/**
 * Writes an answer in the thread. One message id per draft: a double click or a retried request never
 * sends twice; after a successful send the next draft gets a new id.
 */
export function ReplyComposer({
  replyId,
  from,
  to,
  contactEmail,
  value,
}: {
  replyId: string;
  from: string;
  to: string;
  contactEmail: string;
  // A campaign's value message waiting for approval (feature 020): sent under the draft's own id.
  value?: { id: string; body: string; image: { id: string; alt: string } | null; attachment: { id: string; name: string; size: number } | null } | null;
}) {
  const t = useTranslations("inbox.composer");
  const router = useRouter();
  const [body, setBody] = useState(value?.body ?? "");
  const [draftId, setDraftId] = useState(() => value?.id ?? crypto.randomUUID());
  const [keep, setKeep] = useState({ image: true, attachment: true });
  const [dismissing, startDismissing] = useTransition();
  // A value message that appears later (the category was just changed) takes over the composer.
  const [shownValue, setShownValue] = useState(value?.id ?? null);
  if ((value?.id ?? null) !== shownValue) {
    setShownValue(value?.id ?? null);
    if (value) {
      setBody(value.body);
      setDraftId(value.id);
      setKeep({ image: true, attachment: true });
    }
  }
  const [message, setMessage] = useState<{ error?: string; success?: string }>({});
  const [sending, startSending] = useLongTask();
  const [drafting, startDrafting] = useLongTask();
  // Someone other than the contact wrote: the member confirms the recipient before anything goes out.
  const otherRecipient = to !== contactEmail;
  const [confirmed, setConfirmed] = useState(false);

  const errorText = useErrorText("inbox.composer");
  const send = () =>
    startSending(async () => {
      setMessage({});
      const result = await runLong("sendReply", draftId, replyId, body, value ? { keepImage: keep.image, keepAttachment: keep.attachment } : undefined);
      if (!result.ok) {
        // The message may have arrived: a second click is a new, deliberate send (a value message keeps its id).
        if (result.error === "send_uncertain" && !value) setDraftId(crypto.randomUUID());
        return setMessage({ error: errorText(result.error) });
      }
      setBody("");
      setDraftId(crypto.randomUUID());
      setMessage({ success: t("sent") });
      router.refresh();
    });
  const dismiss = () =>
    startDismissing(async () => {
      if (!value) return;
      const result = await dismissValueAction(value.id);
      if (!result.ok) return setMessage({ error: errorText(result.error) });
      setBody("");
      setDraftId(crypto.randomUUID());
      router.refresh();
    });
  const draft = () =>
    startDrafting(async () => {
      setMessage({});
      const result = await runLong("draftReply", replyId);
      if (!result.ok) return setMessage({ error: errorText(result.error) });
      setBody(result.body);
    });

  return (
    // Unsent text the member wrote (not an untouched value message): j/k/e shortcuts pause so it is never lost.
    <section
      aria-labelledby="composer-title"
      data-draft={body.trim() && body !== (value?.body ?? "") ? "" : undefined}
      className="glass-dense grid min-w-0 grid-cols-1 gap-3 rounded-lg p-5"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="composer-title" className="text-base font-semibold">
          {value ? t("value.title") : t("title")}
        </h2>
        <p className="min-w-0 text-xs text-muted-foreground [overflow-wrap:anywhere]">{t("route", { from, to })}</p>
      </div>
      {value && <p className="text-sm text-text-secondary">{t("value.intro")}</p>}
      <Textarea
        id="reply-body"
        label={t("body")}
        help={t("help")}
        rows={7}
        maxLength={10_000}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        disabled={sending}
        className="resize-y text-base leading-6 md:text-sm"
      />
      {value && (value.image || value.attachment) && (
        <div className="grid gap-3 rounded-md border border-border p-3">
          {value.image && (
            <label className="flex flex-wrap items-center gap-3 text-sm">
              <input type="checkbox" checked={keep.image} onChange={(e) => setKeep({ ...keep, image: e.target.checked })} className="size-4 accent-[var(--brand-ink)]" />
              <span className={keep.image ? "" : "text-text-secondary line-through"}>{t("value.withImage")}</span>
              <MediaThumb id={value.image.id} alt={value.image.alt} size={96} className={`transition-opacity ${keep.image ? "" : "opacity-40"}`} />
            </label>
          )}
          {value.attachment && (
            <label className="flex flex-wrap items-center gap-3 text-sm">
              <input type="checkbox" checked={keep.attachment} onChange={(e) => setKeep({ ...keep, attachment: e.target.checked })} className="size-4 accent-[var(--brand-ink)]" />
              <FileText aria-hidden="true" className="size-4 text-text-secondary" />
              <span className={keep.attachment ? "" : "text-text-secondary line-through"}>
                {t("value.withPdf", { name: value.attachment.name, kb: Math.max(1, Math.round(value.attachment.size / 1024)) })}
              </span>
            </label>
          )}
        </div>
      )}
      {otherRecipient && (
        <div className="grid gap-2 rounded-md bg-warning/10 p-3 text-sm">
          <p className="text-warning">{t("otherRecipient", { to, contact: contactEmail })}</p>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} className="size-4 accent-[var(--brand-ink)]" />
            {t("confirmRecipient", { to })}
          </label>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button pending={sending} onClick={send} disabled={drafting || dismissing || !body.trim() || (otherRecipient && !confirmed)}>
          {sending ? t("sending") : value ? t("value.send") : t("send")}
        </Button>
        {value ? (
          <Button variant="ghost" pending={dismissing} onClick={dismiss} disabled={sending}>
            {t("value.dismiss")}
          </Button>
        ) : (
          <Button variant="secondary" pending={drafting} onClick={draft} disabled={sending}>
            {!drafting && <Sparkles aria-hidden="true" />}
            {drafting ? t("drafting") : t("draft")}
          </Button>
        )}
      </div>
      {(message.error || message.success) && <FormMessage error={message.error} success={message.success} />}
    </section>
  );
}
