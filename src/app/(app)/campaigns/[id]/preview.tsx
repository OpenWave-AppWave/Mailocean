"use client";

import { runLong } from "@/lib/run-long";
import { useTranslations } from "next-intl";
import { type FormEvent, useState, useTransition } from "react";
import { NativeSelect } from "@/components/native-select";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MISSING_CLOSE, MISSING_OPEN } from "@/lib/template";
import { previewAction, searchAudienceAction } from "../actions";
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
  const [pending, startTransition] = useTransition();
  const tAll = useTranslations();
  const sendTest = (stepIndex: number, variantIndex: number) =>
    startTransition(async () => {
      if (!contactId) return;
      const key = `${stepIndex}:${variantIndex}`;
      const result = await runLong("sendTest", { campaignId, contactId, mailboxId, stepIndex, variantIndex });
      setTestResult(result.ok ? { key, success: t("testSent") } : { key, error: tAll(`campaigns.errors.${result.error}`) });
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
          <p className="text-sm text-text-secondary">
            {rendered.sender ? t("from", { name: rendered.sender.displayName, email: rendered.sender.email }) : t("noSender")} · {t("to", { email: rendered.contact.email })}
          </p>
          {rendered.steps.map((step, index) => (
            <article key={step.id} className="grid gap-3 rounded-md border border-border p-4">
              <h4 className="text-sm font-semibold">
                {t("step", { number: index + 1 })} · {index === 0 ? t("atLaunch") : t("after", { count: step.delayDays })}
              </h4>
              {step.variants.map((v, vi) => (
                <div key={v.id} className="grid gap-1">
                  {step.variants.length > 1 && <p className="text-xs font-medium text-text-secondary">{t("variant", { letter: LETTERS[vi] })}</p>}
                  <p className="text-sm">
                    <span className="font-medium">{t("subject")}:</span> <WithGaps text={v.subject} />
                  </p>
                  <div className="grid gap-3 rounded-md bg-muted/50 p-3 text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">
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
