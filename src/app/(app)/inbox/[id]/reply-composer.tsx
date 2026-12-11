"use client";

import { Sparkles } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { FormMessage } from "@/components/form-message";
import { Textarea } from "@/components/textarea";
import { Button } from "@/components/ui/button";
import { draftReplyAction, sendReplyAction } from "../actions";

/**
 * Writes an answer in the thread. One message id per draft: a double click or a retried request never
 * sends twice; after a successful send the next draft gets a new id.
 */
export function ReplyComposer({ replyId, from, to, contactEmail }: { replyId: string; from: string; to: string; contactEmail: string }) {
  const t = useTranslations("inbox.composer");
  const router = useRouter();
  const [body, setBody] = useState("");
  const [draftId, setDraftId] = useState(() => crypto.randomUUID());
  const [message, setMessage] = useState<{ error?: string; success?: string }>({});
  const [sending, startSending] = useTransition();
  const [drafting, startDrafting] = useTransition();
  // Someone other than the contact wrote: the member confirms the recipient before anything goes out.
  const otherRecipient = to !== contactEmail;
  const [confirmed, setConfirmed] = useState(false);

  const errorText = (code: string) => (t.has(`errors.${code}`) ? t(`errors.${code}`) : t("errors.generic"));
  const send = () =>
    startSending(async () => {
      setMessage({});
      const result = await sendReplyAction(draftId, replyId, body);
      if (!result.ok) {
        // The message may have arrived: a second click is a new, deliberate send.
        if (result.error === "send_uncertain") setDraftId(crypto.randomUUID());
        return setMessage({ error: errorText(result.error) });
      }
      setBody("");
      setDraftId(crypto.randomUUID());
      setMessage({ success: t("sent") });
      router.refresh();
    });
  const draft = () =>
    startDrafting(async () => {
      setMessage({});
      const result = await draftReplyAction(replyId);
      if (!result.ok) return setMessage({ error: errorText(result.error) });
      setBody(result.body);
    });

  return (
    <section aria-labelledby="composer-title" className="glass-dense grid min-w-0 grid-cols-1 gap-3 rounded-lg p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="composer-title" className="text-base font-semibold">
          {t("title")}
        </h2>
        <p className="min-w-0 text-xs text-muted-foreground [overflow-wrap:anywhere]">{t("route", { from, to })}</p>
      </div>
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
        <Button pending={sending} onClick={send} disabled={drafting || !body.trim() || (otherRecipient && !confirmed)}>
          {sending ? t("sending") : t("send")}
        </Button>
        <Button variant="secondary" pending={drafting} onClick={draft} disabled={sending}>
          {!drafting && <Sparkles aria-hidden="true" />}
          {drafting ? t("drafting") : t("draft")}
        </Button>
      </div>
      {(message.error || message.success) && <FormMessage error={message.error} success={message.success} />}
    </section>
  );
}
