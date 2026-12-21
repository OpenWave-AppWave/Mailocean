"use client";

import { useErrorText } from "@/lib/error-text";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { useTranslations } from "next-intl";
import { type FormEvent, useEffect, useState, useTransition } from "react";
import { NativeSelect } from "@/components/native-select";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MISSING_CLOSE, MISSING_OPEN } from "@/lib/template";
import { previewAction, searchAudienceAction, type SequenceFormInput } from "../actions";
import { FormMessage } from "@/components/form-message";
import { MediaThumb } from "@/components/media-thumb";

type Found = Awaited<ReturnType<typeof searchAudienceAction>>;
type Rendered = NonNullable<Awaited<ReturnType<typeof previewAction>>>;
const LETTERS = "ABCDE";
const MARKED = new RegExp(`${MISSING_OPEN}([^${MISSING_CLOSE}]*)${MISSING_CLOSE}`);

/** Text with missing-value markers turned into highlighted placeholders. */
function WithGaps({ text }: { text: string }) {
  const parts = text.split(MARKED);
  return parts.map((part, i) =>
    i % 2 === 1 ? (
      <mark key={i} className="rounded bg-warning/25 px-1 text-foreground">{`{{${part}}}`}</mark>
    ) : (
      part
    ),
  );
}

export function Preview({ campaignId, mailboxes }: { campaignId: string; mailboxes: { id: string; email: string }[] }) {
  const t = useTranslations("campaigns.preview");
  const [q, setQ] = useState("");
  const [found, setFound] = useState<Found | null>(null);
  const [chosenMailbox, setMailboxId] = useState(mailboxes[0]?.id ?? "");
  // The campaign's mailboxes can change after this component mounted (saving the audience refreshes the page).
  const mailboxId = mailboxes.some((m) => m.id === chosenMailbox) ? chosenMailbox : (mailboxes[0]?.id ?? "");
  const [contactId, setContactId] = useState<string | null>(null);
  const [rendered, setRendered] = useState<Rendered | null>(null);
  const [testResult, setTestResult] = useState<{ key: string; error?: string; success?: string } | null>(null);
  const [loading, startTransition] = useTransition();
  const [sending, startSending] = useLongTask();
  const pending = loading || sending;
  const errorText = useErrorText("campaigns");
  const sendTest = (stepIndex: number, variantIndex: number) =>
    startSending(async () => {
      if (!contactId) return;
      const key = `${stepIndex}:${variantIndex}`;
      const result = await runLong("sendTest", { campaignId, contactId, mailboxId, stepIndex, variantIndex });
      setTestResult(result.ok ? { key, success: t("testSent") } : { key, error: errorText(result.error) });
    });

  const show = (id: string, box = mailboxId) =>
    startTransition(async () => {
      setContactId(id);
      setRendered(await previewAction(campaignId, id, box || null));
    });

  return (
    <div className="grid gap-4">
      <form
        role="search"
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault();
          startTransition(async () => setFound(await searchAudienceAction(campaignId, q)));
        }}
      >
        <div className="grid gap-1.5">
          <Label htmlFor="preview-q">{t("search")}</Label>
          <Input id="preview-q" type="search" value={q} onChange={(e) => setQ(e.target.value)} className="w-64" />
        </div>
        <Button type="submit" variant="secondary" disabled={pending}>
          {t("find")}
        </Button>
        {mailboxes.length > 0 && (
          <div className="grid gap-1.5">
            <Label htmlFor="preview-mailbox">{t("mailbox")}</Label>
            <NativeSelect
              id="preview-mailbox"
              value={mailboxId}
              onChange={(e) => {
                setMailboxId(e.target.value);
                if (contactId) show(contactId, e.target.value);
              }}
            >
              {mailboxes.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.email}
                </option>
              ))}
            </NativeSelect>
          </div>
        )}
      </form>
      {found && found.length === 0 && <p className="text-sm text-muted-foreground">{t("noContacts")}</p>}
      {found && found.length > 0 && (
        <ul className="flex flex-wrap gap-2" aria-label={t("results")}>
          {found.map((c) => (
            <li key={c.id}>
              <Button type="button" size="sm" variant={c.id === contactId ? "default" : "secondary"} aria-pressed={c.id === contactId} onClick={() => show(c.id)}>
                {c.email}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {rendered && (
        <div className="grid gap-4" aria-live="polite">
          <div className="grid gap-0.5 text-sm text-text-secondary">
            <p>{rendered.sender ? t("from", { name: rendered.sender.displayName, email: rendered.sender.email }) : t("noSender")}</p>
            <p>{t("to", { email: rendered.contact.email })}</p>
          </div>
          {rendered.steps.map((step, index) => (
            <article key={step.id} className="grid gap-3">
              <h4 className="flex flex-wrap items-baseline gap-x-2 text-sm font-medium">
                {t("step", { number: index + 1 })}{" "}
                <span className="text-xs font-normal text-muted-foreground">{index === 0 ? t("atLaunch") : t("after", { count: step.delayDays })}</span>
              </h4>
              {step.variants.map((v, vi) => (
                <div key={v.id} className="grid gap-1">
                  {step.variants.length > 1 && <p className="text-xs font-medium text-text-secondary">{t("variant", { letter: LETTERS[vi] })}</p>}
                  <p className="text-sm">
                    <span className="font-medium">{t("subject")}:</span> <WithGaps text={v.subject} />
                  </p>
                  <div className="grid max-w-[68ch] gap-3 bg-muted p-3 text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">
                    <div>
                      <WithGaps text={v.body} />
                    </div>
                    {v.image && <MediaThumb id={v.image.id} alt={v.image.alt} size={240} />}
                    {v.signature && <div>{v.signature}</div>}
                  </div>
                  {v.missing.length > 0 && <p className="text-xs text-destructive">{t("missing", { names: v.missing.join(", ") })}</p>}
                  {mailboxes.length > 0 && (
                    <div className="flex flex-wrap items-center gap-3">
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        disabled={pending}
                        aria-label={t("sendTestLabel", { number: index + 1, letter: LETTERS[vi] })}
                        onClick={() => sendTest(index, vi)}
                      >
                        {t("sendTest")}
                      </Button>
                      {testResult?.key === `${index}:${vi}` && <FormMessage error={testResult.error} success={testResult.success} />}
                    </div>
                  )}
                </div>
              ))}
            </article>
          ))}
          <p className="text-xs text-muted-foreground">{t("unsubscribeNote")}</p>
        </div>
      )}
    </div>
  );
}

/**
 * The sequence step's live preview: the step and variant being edited, rendered for one recipient from the
 * editor's unsaved content (debounced). Test sends stay on the Review step, which uses the saved sequence.
 */
export function LivePreview({
  campaignId,
  mailboxes,
  steps,
  focus,
}: {
  campaignId: string;
  mailboxes: { id: string; email: string }[];
  steps: SequenceFormInput;
  focus: { step: number; variant: number };
}) {
  const t = useTranslations("campaigns.preview");
  const [q, setQ] = useState("");
  const [found, setFound] = useState<Found>([]);
  const [chosen, setChosen] = useState("");
  const contactId = found.some((c) => c.id === chosen) ? chosen : (found[0]?.id ?? "");
  const [rendered, setRendered] = useState<{ for: string; result: Rendered | null } | null>(null);
  const json = JSON.stringify(steps);

  // Recipients matching the search (the first ones when empty).
  useEffect(() => {
    let live = true;
    const timer = setTimeout(async () => {
      const result = await searchAudienceAction(campaignId, q);
      if (live) setFound(result);
    }, q ? 300 : 0);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [campaignId, q]);

  useEffect(() => {
    if (!contactId) return;
    let live = true;
    const timer = setTimeout(async () => {
      // Through /api/run: Server Actions run one at a time per tab, and a render every 700 ms would hold up saves.
      const result = await runLong("preview", campaignId, contactId, mailboxes[0]?.id ?? null, JSON.parse(json));
      // A refused or failed render keeps the last one on screen.
      if (live && result && !("ok" in result)) setRendered({ for: contactId, result });
    }, 700);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [campaignId, contactId, mailboxes, json]);

  const step = rendered?.for === contactId ? rendered.result?.steps[focus.step] : undefined;
  const variant = step?.variants[focus.variant] ?? step?.variants[0];

  return (
    <>
      <h4 id="live-preview" className="text-base font-medium">
        {t("live.title")}
      </h4>
      <div className="grid gap-2">
        <div className="grid gap-1.5">
          <Label htmlFor="live-q">{t("live.search")}</Label>
          <Input id="live-q" type="search" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" />
        </div>
        {found.length > 0 && (
          <div className="grid gap-1.5">
            <Label htmlFor="live-contact">{t("live.contact")}</Label>
            <NativeSelect id="live-contact" value={contactId} onChange={(e) => setChosen(e.target.value)}>
              {found.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.email}
                </option>
              ))}
            </NativeSelect>
          </div>
        )}
      </div>
      {found.length === 0 ? (
        <p className="text-sm text-muted-foreground">{q ? t("noContacts") : t("live.noAudience")}</p>
      ) : !variant || !step ? (
        <p className="text-sm text-muted-foreground">{t("live.loading")}</p>
      ) : (
        <article className="grid gap-2 text-sm">
          <p className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
            <span className="font-medium text-text-secondary">{t("step", { number: focus.step + 1 })}</span>{" "}
            {(steps[focus.step]?.variants.length ?? 0) > 1 && <span>{t("variant", { letter: LETTERS[focus.variant] })} </span>}
            <span>{focus.step === 0 ? t("atLaunch") : t("after", { count: step.delayDays })}</span>
          </p>
          <p className="text-xs text-text-secondary [overflow-wrap:anywhere]">
            {rendered?.result?.sender ? t("from", { name: rendered.result.sender.displayName, email: rendered.result.sender.email }) : t("noSender")}
          </p>
          <p>
            <span className="font-medium">{t("subject")}:</span> <WithGaps text={variant.subject} />
          </p>
          <div className="grid gap-3 bg-field p-3 whitespace-pre-wrap shadow-[inset_0_0_0_1px_var(--border)] [overflow-wrap:anywhere]">
            <div>
              <WithGaps text={variant.body} />
            </div>
            {variant.image && <MediaThumb id={variant.image.id} alt={variant.image.alt} size={200} />}
            {variant.signature && <div>{variant.signature}</div>}
          </div>
          {variant.missing.length > 0 && <p className="text-xs text-destructive">{t("missing", { names: variant.missing.join(", ") })}</p>}
        </article>
      )}
    </>
  );
}
