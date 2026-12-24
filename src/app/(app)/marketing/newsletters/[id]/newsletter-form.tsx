"use client";

import { useTranslations } from "next-intl";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { RemoveDialog } from "@/app/(app)/integrations/remove-dialog";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { AiCopy } from "@/components/mail-editor/ai-copy";
import type { LibraryImage } from "@/components/mail-editor/mail-editor";
import { MailPreview } from "@/components/mail-editor/mail-preview";
import { useSavedForm } from "@/components/save-bar";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { errorText as errorTextOf, useErrorText } from "@/lib/error-text";
import type { MailNode } from "@/lib/mailing/content";
import type { RenderBrand } from "@/lib/mailing/render";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { deleteNewsletterAction, type NewsletterFormInput, saveNewsletterAction } from "../actions";
import { type Readiness, StartPanel } from "./start-panel";

// The editor is most of the page's weight; the rest of the form is there at once.
const MailEditor = dynamic(() => import("@/components/mail-editor/mail-editor"), { ssr: false, loading: () => <div className="h-[36rem] shadow-[inset_0_0_0_1px_var(--border)]" /> });

type Values = Omit<NewsletterFormInput, "doc" | "test"> & { doc: MailNode; test: { subject: string; share: string; hours: string } | null };
/** Who gets it and when. A message of a series has none of this: the series decides. */
type Sending = { lists: { id: string; name: string; people: number }[]; segments: { value: string; label: string }[]; readiness: Readiness };
type Props = { id: string; brandId: string; products: { value: string; label: string }[]; brand: RenderBrand; sending: Sending | null; images: LibraryImage[]; variables: string[]; me: string; initial: Values };

export function NewsletterForm({ id, brandId, products, brand, sending, images, variables, me, initial }: Props) {
  const t = useTranslations("marketing.newsletters");
  const tt = useTranslations("marketing.templates");
  const root = useTranslations();
  const errorText = useErrorText("marketing");
  const router = useRouter();
  const toast = useToast();
  const [error, setError] = useState<string>();
  const [testing, startTest] = useLongTask();
  const [pending, start] = useTransition();
  const explain = (result: { error: string; name?: string }) => {
    if (result.error.startsWith("smtp_")) return tt("testFailed", { reason: root.has(`mailboxes.connection.${result.error.slice(5)}`) ? root(`mailboxes.connection.${result.error.slice(5)}`) : errorTextOf(root, result.error, "marketing") });
    return `${errorText(result.error)}${result.name ? ` (${result.name})` : ""}`;
  };
  const { value, setValue, dirty, submit } = useSavedForm<Values>({
    id: "newsletter",
    label: tt("content"),
    initial,
    save: async (next) => {
      const result = await saveNewsletterAction(id, next);
      setError(result.ok ? undefined : explain(result));
      return result.ok ? { ok: true } : result;
    },
  });
  const set = (change: Partial<Values>) => setValue((current) => ({ ...current, ...change }));
  const setTest = (change: Partial<NonNullable<Values["test"]>>) => setValue((current) => ({ ...current, test: current.test && { ...current.test, ...change } }));
  const examples = useMemo(() => ({ firstName: me }), [me]);

  return (
    <div className="grid gap-10">
      <form
        method="post"
        className="grid gap-6"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="surface-panel grid items-start gap-5 p-5 @xl/main:grid-cols-2">
          <Field id="newsletter-name" label={t("name")} help={t("nameHelp")} required maxLength={80} value={value.name} onChange={(e) => set({ name: e.target.value })} />
          {sending && (
            <fieldset className="grid content-start gap-2">
              <legend className="mb-1.5 text-sm font-medium">{t("lists")}</legend>
              {sending.lists.length === 0 && <p className="text-sm text-text-secondary">{t("noLists")}</p>}
              {sending.lists.map((list) => (
                <label key={list.id} className="flex min-w-0 items-center gap-2 text-sm">
                  <Checkbox checked={value.listIds.includes(list.id)} onChange={(e) => set({ listIds: sending.lists.map((l) => l.id).filter((one) => (one === list.id ? e.target.checked : value.listIds.includes(one))) })} />
                  <span className="truncate">{list.name}</span> <span className="shrink-0 text-text-secondary tabular-nums">({t("listPeople", { count: list.people })})</span>
                </label>
              ))}
              {(sending.segments.length > 0 || value.segmentId) && (
                <div className="mt-2 grid gap-1.5">
                  <Label htmlFor="newsletter-segment">{t("segment")}</Label>
                  <Select id="newsletter-segment" value={value.segmentId || "all"} onValueChange={(chosen) => set({ segmentId: chosen === "all" ? "" : chosen })} options={[{ value: "all", label: t("everyone") }, ...sending.segments]} />
                </div>
              )}
            </fieldset>
          )}
          <Field id="newsletter-subject" label={tt("fields.subject")} required maxLength={200} value={value.subject} onChange={(e) => set({ subject: e.target.value })} />
          <Field id="newsletter-preheader" label={tt("fields.preheader")} help={tt("preheaderHelp")} maxLength={200} value={value.preheader} onChange={(e) => set({ preheader: e.target.value })} />
          {sending && (
            <fieldset className="grid gap-4 @xl/main:col-span-2">
              <legend className="sr-only">{t("test.title")}</legend>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={value.test !== null} onChange={(e) => set({ test: e.target.checked ? { subject: "", share: "30", hours: "4" } : null })} />
                {t("test.title")}
              </label>
              {value.test && (
                <>
                  <div className="grid items-start gap-4 @xl/main:grid-cols-[1fr_auto_auto]">
                    <Field id="newsletter-subject-b" label={t("test.subject")} required maxLength={200} value={value.test.subject} onChange={(e) => setTest({ subject: e.target.value })} />
                    <Field id="newsletter-share" type="number" label={t("test.share")} required min={10} max={100} className="w-28" value={String(value.test.share)} onChange={(e) => setTest({ share: e.target.value })} />
                    <Field id="newsletter-hours" type="number" label={t("test.hours")} required min={1} max={72} className="w-28" value={String(value.test.hours)} onChange={(e) => setTest({ hours: e.target.value })} />
                  </div>
                  <p className="max-w-prose text-xs text-muted-foreground">{t("test.help")}</p>
                </>
              )}
            </fieldset>
          )}
        </div>
        <section aria-labelledby="newsletter-content" className="grid gap-3">
          <h2 id="newsletter-content" className="text-base font-medium">
            {tt("content")}
          </h2>
          <AiCopy brandId={brandId} kind="marketing" words={{ subject: value.subject, preheader: value.preheader, doc: value.doc }} products={products} onChange={set} />
          <MailEditor
            id="mail-content"
            label={tt("content")}
            doc={value.doc}
            onChange={(doc) => set({ doc })}
            look={brand.look}
            variables={variables}
            images={images}
            mast={
              brand.logo ? (
                // eslint-disable-next-line @next/next/no-img-element -- the mail's logo at the size readers see
                <img src={`/api/media/${brand.logo.id}`} alt={brand.logo.alt} className="h-10 w-auto max-w-60" />
              ) : (
                brand.name
              )
            }
          />
        </section>
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>

      <FormMessage error={error} />
      <MailPreview content={value} brand={brand} stream="marketing" examples={examples} />

      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="secondary"
          pending={testing}
          onClick={() =>
            startTest(async () => {
              setError(undefined);
              const result = await runLong("testNewsletter", id, value);
              if (!result.ok) return setError(explain(result));
              toast({ title: tt("testSent", { email: result.to }) });
            })
          }
        >
          {tt("test")}
        </Button>
        {sending && (
          <RemoveDialog
            trigger={t("delete")}
            title={t("deleteTitle", { name: initial.name })}
            body={t("deleteBody")}
            confirm={t("delete")}
            disabled={pending}
            onConfirm={() =>
              start(async () => {
                const result = await deleteNewsletterAction(id);
                if (!result.ok) return setError(errorText(result.error));
                toast({ title: t("deleted") });
                router.push("/marketing/newsletters");
              })
            }
          />
        )}
      </div>

      {sending && <StartPanel id={id} brandId={brandId} readiness={sending.readiness} unsaved={dirty} />}
    </div>
  );
}
