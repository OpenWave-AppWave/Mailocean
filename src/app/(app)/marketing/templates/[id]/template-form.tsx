"use client";

import { useTranslations } from "next-intl";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import type { MailStream } from "@/db/schema";
import { RemoveDialog } from "@/app/(app)/integrations/remove-dialog";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { AiCopy } from "@/components/mail-editor/ai-copy";
import type { LibraryImage } from "@/components/mail-editor/mail-editor";
import { MailPreview } from "@/components/mail-editor/mail-preview";
import { OwnPasswordField } from "@/components/own-password-field";
import { useSavedForm } from "@/components/save-bar";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Select } from "@/components/ui/select";
import { errorText as errorTextOf, useErrorText } from "@/lib/error-text";
import type { MailNode } from "@/lib/mailing/content";
import type { RenderBrand } from "@/lib/mailing/render";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { createTemplateAction, deleteTemplateAction, saveTemplateAction, type TemplateFormInput } from "../actions";

// The editor is most of the page's weight; the rest of the form is there at once.
const MailEditor = dynamic(() => import("@/components/mail-editor/mail-editor"), { ssr: false, loading: () => <div className="h-[36rem] shadow-[inset_0_0_0_1px_var(--border)]" /> });

type Values = Omit<TemplateFormInput, "doc"> & { doc: MailNode };
type Props = { id: string; brandId: string; products: { value: string; label: string }[]; kind: MailStream; initial: Values; brand: RenderBrand; images: LibraryImage[]; variables: string[]; me: string };

/** The bar with "Save" would cover it. */
const bringIntoView = (el: HTMLElement | null) => el?.scrollIntoView({ block: "center" });

export function TemplateForm({ id, brandId, products, kind, initial, brand, images, variables, me }: Props) {
  const t = useTranslations("marketing.templates");
  const root = useTranslations();
  const errorText = useErrorText("marketing");
  const router = useRouter();
  const toast = useToast();
  const [error, setError] = useState<string>();
  /** The server found a link that leads readers somewhere new. */
  const [asks, setAsks] = useState(false);
  const [own, setOwn] = useState("");
  const [testing, startTest] = useLongTask();
  const [pending, start] = useTransition();
  /** Some refusals name the variable or value they are about. */
  const explain = (result: { error: string; name?: string }) => {
    if (result.error.startsWith("smtp_")) return t("testFailed", { reason: root.has(`mailboxes.connection.${result.error.slice(5)}`) ? root(`mailboxes.connection.${result.error.slice(5)}`) : errorTextOf(root, result.error, "marketing") });
    return `${errorText(result.error)}${result.name ? ` (${result.name})` : ""}`;
  };
  const { value, setValue, submit } = useSavedForm<Values>({
    id: "template",
    label: t("content"),
    initial,
    save: async (next) => {
      const result = await saveTemplateAction(id, next, own);
      setOwn("");
      setAsks(!result.ok && (result.error === "own_password_required" || (asks && result.error === "wrong_password")));
      setError(result.ok ? undefined : explain(result));
      return result.ok ? { ok: true } : result;
    },
  });
  const transactional = kind === "transactional";
  const names = transactional ? value.values.map((v) => v.name).filter(Boolean) : variables;
  const examples = useMemo(() => (transactional ? Object.fromEntries(value.values.map((v) => [v.name, v.example])) : { firstName: me }), [transactional, value.values, me]);
  const set = (change: Partial<Values>) => setValue((current) => ({ ...current, ...change }));
  const setRow = (at: number, change: Partial<Values["values"][number]>) => set({ values: value.values.map((row, i) => (i === at ? { ...row, ...change } : row)) });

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
        <div className="surface-panel grid items-start gap-4 p-5 @xl/main:grid-cols-2">
          <Field id="template-name" label={t("fields.name")} required maxLength={80} value={value.name} onChange={(e) => set({ name: e.target.value })} />
          {transactional && <Field id="template-key" label={t("fields.key")} help={t("keyHelp")} required maxLength={60} spellCheck={false} className="font-mono" value={value.key} onChange={(e) => set({ key: e.target.value.toLowerCase() })} />}
          <Field id="template-subject" label={t("fields.subject")} required maxLength={200} value={value.subject} onChange={(e) => set({ subject: e.target.value })} />
          <Field id="template-preheader" label={t("fields.preheader")} help={t("preheaderHelp")} maxLength={200} value={value.preheader} onChange={(e) => set({ preheader: e.target.value })} />
        </div>

        {transactional && (
          <fieldset className="surface-panel grid gap-4 p-5">
            <legend className="float-left mb-1 text-base font-medium">{t("values")}</legend>
            <p className="clear-left max-w-prose text-sm text-text-secondary">{t("valuesHelp")}</p>
            <ul className="grid gap-4">
              {value.values.map((row, i) => (
                <li key={i} className="grid items-end gap-3 @2xl/main:grid-cols-[1fr_8rem_1.5fr_auto_auto]">
                  <Field id={`value-name-${i}`} label={t("fields.valueName")} required maxLength={40} spellCheck={false} className="font-mono" value={row.name} onChange={(e) => setRow(i, { name: e.target.value })} />
                  <Select aria-label={t("valueType", { name: row.name })} value={row.type} onValueChange={(type) => setRow(i, { type: type as "text" | "link" })} options={(["text", "link"] as const).map((type) => ({ value: type, label: t(`types.${type}`) }))} />
                  <Field id={`value-example-${i}`} label={t("fields.example")} maxLength={500} value={row.example} onChange={(e) => setRow(i, { example: e.target.value })} />
                  <label className="flex h-8 items-center gap-2 text-sm">
                    <Checkbox checked={row.required} onChange={(e) => setRow(i, { required: e.target.checked })} />
                    {t("required")}
                  </label>
                  <Button type="button" variant="destructive-ghost" aria-label={t("removeValue", { name: row.name })} onClick={() => set({ values: value.values.filter((_, at) => at !== i) })}>
                    {t("remove")}
                  </Button>
                </li>
              ))}
            </ul>
            <Button type="button" variant="secondary" className="justify-self-start" disabled={value.values.length >= 30} onClick={() => set({ values: [...value.values, { name: "", type: "text", required: true, example: "" }] })}>
              {t("addValue")}
            </Button>
          </fieldset>
        )}

        <section aria-labelledby="template-content" className="grid gap-3">
          <div className="grid gap-1">
            <h2 id="template-content" className="text-base font-medium">
              {t("content")}
            </h2>
            <p className="max-w-prose text-sm text-text-secondary">{t.rich("contentHelp", { link: (chunks) => <Link href="/campaigns/media" className="text-foreground underline underline-offset-2">{chunks}</Link> })}</p>
          </div>
          <AiCopy brandId={brandId} kind={kind} words={{ subject: value.subject, preheader: value.preheader, doc: value.doc }} products={products} onChange={set} />
          <MailEditor
            id="mail-content"
            label={t("content")}
            doc={value.doc}
            onChange={(doc) => set({ doc })}
            look={brand.look}
            variables={names}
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
      {asks && (
        <div ref={bringIntoView} className="grid max-w-md gap-2">
          <p className="text-sm text-text-secondary">{t("linkProof")}</p>
          <OwnPasswordField id="template-own-password" value={own} onChange={setOwn} required={false} />
        </div>
      )}
      <MailPreview content={value} brand={brand} stream={kind} examples={examples} />

      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="secondary"
          pending={testing}
          onClick={() =>
            startTest(async () => {
              setError(undefined);
              const result = await runLong("testTemplate", id, value);
              if (!result.ok) return setError(explain(result));
              toast({ title: t("testSent", { email: result.to }) });
            })
          }
        >
          {t("test")}
        </Button>
        <Button
          type="button"
          variant="secondary"
          disabled={pending}
          onClick={() =>
            start(async () => {
              const result = await createTemplateAction({ copyOf: id });
              if (!result.ok) return setError(errorText(result.error));
              toast({ title: t("duplicated") });
              router.push(`/marketing/templates/${result.id}`);
            })
          }
        >
          {t("duplicate")}
        </Button>
        <RemoveDialog
          trigger={t("delete")}
          title={t("deleteTitle", { name: initial.name })}
          body={t(transactional ? "deleteBodyTransactional" : "deleteBody")}
          confirm={t("delete")}
          disabled={pending}
          onConfirm={() =>
            start(async () => {
              const result = await deleteTemplateAction(id);
              if (!result.ok) return setError(errorText(result.error));
              toast({ title: t("deleted") });
              router.push("/marketing/templates");
            })
          }
        />
      </div>
    </div>
  );
}
