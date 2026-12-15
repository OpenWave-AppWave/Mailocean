"use client";

import { runLong } from "@/lib/run-long";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState, useTransition } from "react";
import { FormMessage } from "@/components/form-message";
import { NativeSelect } from "@/components/native-select";
import { Textarea } from "@/components/textarea";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/field";
import { Label } from "@/components/ui/label";
import { MediaThumb } from "@/components/media-thumb";
import { AI_FIELDS, checkTemplate, CONTACT_FIELDS, SENDER_FIELDS, type TemplateIssue } from "@/lib/template";
import type { DraftValue, RewriteMode, Tone } from "@/lib/ai-draft";
import { scoreStep } from "@/lib/draft-score";
import { saveSequenceAction, saveValueMessageAction } from "../actions";

type Variant = { key: string; id?: string; subject: string; body: string; imageId?: string | null };
type ServerStep = { id: string; delayDays: number; variants: { id: string; subject: string; body: string; imageId: string | null }[] };
type Step = { key: string; id?: string; delayDays: number; active: number; variants: Variant[] };
const LETTERS = "ABCDE";
const MAX_STEPS = 10;
const MAX_VARIANTS = 5;
// Kept here (not imported from ai-draft, which is server code); the action validates the same values.
const TONES: Tone[] = ["direct", "formal", "casual"];
const MODES: RewriteMode[] = ["shorter", "simpler", "offer"];

let counter = 0;
const newKey = () => `k${++counter}`;
const fromServer = (steps: ServerStep[]): Step[] =>
  steps.map((s) => ({ key: s.id, id: s.id, delayDays: s.delayDays, active: 0, variants: s.variants.map((v) => ({ key: v.id, ...v })) }));

export function SequenceEditor({
  campaignId,
  initialSteps,
  known,
  hasProduct,
  businessDays,
  images,
  hasValue,
}: {
  campaignId: string;
  initialSteps: ServerStep[];
  known: string[];
  hasProduct: boolean;
  businessDays: boolean;
  images: { id: string; name: string; alt: string | null }[];
  /** The campaign already has a value message (feature 020): a draft replaces it only when asked to. */
  hasValue: boolean;
}) {
  const t = useTranslations();
  const router = useRouter();
  const [steps, setSteps] = useState<Step[]>(() => fromServer(initialSteps));
  const [message, setMessage] = useState<{ error?: string; success?: string }>({});
  const [pending, startTransition] = useTransition();
  const [ai, setAi] = useState({ steps: 6, language: "pl" as "pl" | "en", tone: "direct" as Tone, personalLine: true });
  const [modes, setModes] = useState<Record<string, RewriteMode>>({});
  const [improving, setImproving] = useState<string | null>(null);
  const [stepNote, setStepNote] = useState<{ key: string; error?: string; success?: string } | null>(null);
  const [draft, setDraft] = useState<{ steps: Step[]; value: DraftValue | null } | null>(null);
  const [replaceValue, setReplaceValue] = useState(!hasValue);
  const knownSet = useMemo(() => new Set(known), [known]);
  const builtIn: readonly string[] = [...CONTACT_FIELDS, ...SENDER_FIELDS, ...AI_FIELDS];
  const customKeys = known.filter((k) => !builtIn.includes(k));
  const lastField = useRef(new Map<string, { field: "subject" | "body"; at: number }>());

  const update = (index: number, patch: Partial<Step>) => setSteps(steps.map((s, i) => (i === index ? { ...s, ...patch } : s)));
  const updateVariant = (index: number, patch: Partial<Variant>) => {
    const step = steps[index];
    update(index, { variants: step.variants.map((v, i) => (i === step.active ? { ...v, ...patch } : v)) });
  };
  const move = (index: number, by: number) => {
    const next = [...steps];
    [next[index], next[index + by]] = [next[index + by], next[index]];
    setSteps(next);
  };
  const issueText = (issues: TemplateIssue[]) =>
    issues.map((i) => (i.code === "unknown_variable" ? t("campaigns.sequence.issues.unknown_variable", { name: i.name }) : t(`campaigns.sequence.issues.${i.code}`))).join(" ");
  const insertVariable = (index: number, name: string) => {
    const step = steps[index];
    const variant = step.variants[step.active];
    const target = lastField.current.get(variant.key) ?? { field: "body" as const, at: variant.body.length };
    const current = variant[target.field];
    const token = `{{${name}}}`;
    updateVariant(index, { [target.field]: current.slice(0, target.at) + token + current.slice(target.at) });
    lastField.current.set(variant.key, { field: target.field, at: target.at + token.length });
  };
  const remember = (variantKey: string, field: "subject" | "body") => (event: { currentTarget: HTMLInputElement | HTMLTextAreaElement }) =>
    lastField.current.set(variantKey, { field, at: event.currentTarget.selectionStart ?? event.currentTarget.value.length });

  function save() {
    startTransition(async () => {
      setMessage({});
      const result = await saveSequenceAction(
        campaignId,
        steps.map((s) => ({ id: s.id, delayDays: s.delayDays, variants: s.variants.map((v) => ({ id: v.id, subject: v.subject, body: v.body, imageId: v.imageId ?? null })) })),
      );
      if (!result.ok) return setMessage({ error: t(`campaigns.errors.${result.error}`) });
      setSteps(fromServer(result.steps));
      setMessage({ success: t("campaigns.saved") });
      router.refresh();
    });
  }

  function writeDraft() {
    startTransition(async () => {
      setMessage({});
      const result = await runLong("aiDraft", campaignId, ai);
      if (!result.ok) return setMessage({ error: t(`campaigns.errors.${result.error}`) });
      const drafted = {
        steps: result.steps.map((s) => ({ key: newKey(), delayDays: s.delayDays, active: 0, variants: s.variants.map((v) => ({ key: newKey(), ...v })) })),
        value: result.value,
      };
      setReplaceValue(!hasValue);
      if (steps.some((s) => s.variants.some((v) => v.body.trim() || v.subject.trim())) || (hasValue && result.value)) setDraft(drafted);
      else applyDraft(drafted, true);
    });
  }
  /** Rewrites the step's active variant in the editor; nothing is saved until "Save sequence". */
  function improve(index: number) {
    const step = steps[index];
    const variant = step.variants[step.active] ?? step.variants[0];
    setImproving(step.key);
    setStepNote(null);
    startTransition(async () => {
      const result = await runLong("aiRewriteStep", campaignId, { stepIndex: index, subject: variant.subject, body: variant.body, mode: modes[step.key] ?? "shorter" });
      setImproving(null);
      if (!result.ok) return setStepNote({ key: step.key, error: t(`campaigns.errors.${result.error}`) });
      setSteps((current) =>
        current.map((s) => (s.key === step.key ? { ...s, variants: s.variants.map((v) => (v.key === variant.key ? { ...v, subject: result.subject, body: result.body } : v)) } : s)),
      );
      setStepNote({ key: step.key, success: t("campaigns.sequence.ai.improved") });
    });
  }
  const applyDraft = (drafted: { steps: Step[]; value: DraftValue | null }, withValue: boolean) => {
    setSteps(drafted.steps);
    setDraft(null);
    setMessage({ success: t("campaigns.sequence.ai.inserted") });
    const value = drafted.value;
    if (!value || !withValue) return;
    // The value message is its own section and saves at once; the steps still wait for "Save sequence".
    startTransition(async () => {
      const saved = await saveValueMessageAction(campaignId, value);
      setMessage(saved.ok ? { success: t("campaigns.sequence.ai.insertedWithValue") } : { error: t(`campaigns.errors.${saved.error}`) });
      if (saved.ok) router.refresh();
    });
  };

  return (
    <div className="grid gap-5">
      <div className="grid gap-3 rounded-md border border-border p-3">
        <p className="text-sm font-medium">{t("campaigns.sequence.ai.title")}</p>
        <div className="flex flex-wrap items-end gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor="ai-steps">{t("campaigns.sequence.ai.steps")}</Label>
            <NativeSelect id="ai-steps" value={ai.steps} onChange={(e) => setAi({ ...ai, steps: Number(e.target.value) })}>
              {[1, 2, 3, 4, 5, 6, 7].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="ai-language">{t("campaigns.sequence.ai.language")}</Label>
            <NativeSelect id="ai-language" value={ai.language} onChange={(e) => setAi({ ...ai, language: e.target.value as "pl" | "en" })}>
              <option value="pl">{t("campaigns.sequence.ai.pl")}</option>
              <option value="en">{t("campaigns.sequence.ai.en")}</option>
            </NativeSelect>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="ai-tone">{t("campaigns.sequence.ai.tone")}</Label>
            <NativeSelect id="ai-tone" value={ai.tone} onChange={(e) => setAi({ ...ai, tone: e.target.value as Tone })}>
              {TONES.map((tone) => (
                <option key={tone} value={tone}>
                  {t(`campaigns.sequence.ai.tones.${tone}`)}
                </option>
              ))}
            </NativeSelect>
          </div>
          <label className="flex items-center gap-2 self-center text-sm">
            <input type="checkbox" className="size-4 accent-[var(--brand-ink)]" checked={ai.personalLine} onChange={(e) => setAi({ ...ai, personalLine: e.target.checked })} />
            {t("campaigns.sequence.ai.personalLine")}
          </label>
          <Button pending={pending && !improving} type="button" variant="secondary" disabled={pending || !hasProduct} onClick={writeDraft}>
            {pending && !improving ? t("campaigns.sequence.ai.writing") : t("campaigns.sequence.ai.write")}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">{hasProduct ? t("campaigns.sequence.ai.help") : t("campaigns.sequence.ai.needsProduct")}</p>
      </div>

      <ol className="grid gap-4">
        {steps.map((step, index) => {
          const variant = step.variants[step.active] ?? step.variants[0];
          const number = index + 1;
          const subjectIssues = checkTemplate(variant.subject, knownSet).issues;
          const bodyIssues = checkTemplate(variant.body, knownSet).issues;
          const hints = scoreStep(variant, index);
          const note = stepNote?.key === step.key ? stepNote : null;
          return (
            <li key={step.key} className="grid gap-3 rounded-md border border-border p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-sm font-semibold">{t("campaigns.sequence.step", { number })}</h4>
                <div className="flex gap-1">
                  <Button type="button" size="sm" variant="ghost" disabled={index === 0} onClick={() => move(index, -1)} aria-label={t("campaigns.sequence.moveUp", { number })}>
                    ↑
                  </Button>
                  <Button type="button" size="sm" variant="ghost" disabled={index === steps.length - 1} onClick={() => move(index, 1)} aria-label={t("campaigns.sequence.moveDown", { number })}>
                    ↓
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="text-destructive"
                    disabled={steps.length === 1}
                    onClick={() => setSteps(steps.filter((_, i) => i !== index))}
                    aria-label={t("campaigns.sequence.removeStep", { number })}
                  >
                    {t("campaigns.sequence.remove")}
                  </Button>
                </div>
              </div>
              {index === 0 ? (
                <p className="text-sm text-text-secondary">{t("campaigns.sequence.atLaunch")}</p>
              ) : (
                <Field
                  id={`delay-${step.key}`}
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={60}
                  label={t(businessDays ? "campaigns.sequence.delayBusiness" : "campaigns.sequence.delay", { number })}
                  value={String(step.delayDays)}
                  onChange={(e) => update(index, { delayDays: Math.max(0, Math.min(60, Number(e.target.value) || 0)) })}
                  className="max-w-28"
                />
              )}
              <div className="flex flex-wrap items-center gap-1" role="group" aria-label={t("campaigns.sequence.variants", { number })}>
                {step.variants.map((v, vi) => (
                  <Button key={v.key} type="button" size="sm" variant={vi === step.active ? "default" : "secondary"} aria-pressed={vi === step.active} onClick={() => update(index, { active: vi })}>
                    {t("campaigns.sequence.variant", { letter: LETTERS[vi] })}
                  </Button>
                ))}
                {step.variants.length < MAX_VARIANTS && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      update(index, { variants: [...step.variants, { key: newKey(), subject: variant.subject, body: variant.body, imageId: variant.imageId }], active: step.variants.length })
                    }
                  >
                    {t("campaigns.sequence.addVariant")}
                  </Button>
                )}
                {step.variants.length > 1 && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="text-destructive"
                    onClick={() => update(index, { variants: step.variants.filter((_, vi) => vi !== step.active), active: 0 })}
                  >
                    {t("campaigns.sequence.removeVariant", { letter: LETTERS[step.active] })}
                  </Button>
                )}
              </div>
              <Field
                id={`subject-${variant.key}`}
                label={t("campaigns.sequence.subject", { number, letter: LETTERS[step.active] })}
                help={index === 0 ? undefined : t("campaigns.sequence.subjectFollowUp")}
                error={subjectIssues.length ? issueText(subjectIssues) : undefined}
                maxLength={200}
                value={variant.subject}
                onChange={(e) => updateVariant(index, { subject: e.target.value })}
                onSelect={remember(variant.key, "subject")}
              />
              <Textarea
                id={`body-${variant.key}`}
                label={t("campaigns.sequence.body", { number, letter: LETTERS[step.active] })}
                error={bodyIssues.length ? issueText(bodyIssues) : undefined}
                rows={8}
                maxLength={10_000}
                value={variant.body}
                onChange={(e) => updateVariant(index, { body: e.target.value })}
                onSelect={remember(variant.key, "body")}
              />
              <div className="grid gap-1">
                <p id={`score-${variant.key}`} className="text-xs font-medium">
                  {t("campaigns.sequence.ai.score.title", { letter: LETTERS[step.active] })}
                </p>
                {hints.length ? (
                  <ul aria-labelledby={`score-${variant.key}`} className="grid list-disc gap-0.5 ps-5 text-xs text-text-secondary">
                    {hints.map((hint) => (
                      <li key={hint.code}>{t(`campaigns.sequence.ai.score.${hint.code}`, hint)}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-xs text-text-secondary">{t("campaigns.sequence.ai.score.ok")}</p>
                )}
              </div>
              <div className="flex flex-wrap items-end gap-2">
                <div className="grid gap-1.5">
                  <Label htmlFor={`improve-${step.key}`}>{t("campaigns.sequence.ai.improveMode", { number })}</Label>
                  <NativeSelect id={`improve-${step.key}`} value={modes[step.key] ?? "shorter"} onChange={(e) => setModes({ ...modes, [step.key]: e.target.value as RewriteMode })}>
                    {MODES.map((mode) => (
                      <option key={mode} value={mode}>
                        {t(`campaigns.sequence.ai.modes.${mode}`)}
                      </option>
                    ))}
                  </NativeSelect>
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  pending={improving === step.key}
                  disabled={pending || !hasProduct || !variant.body.trim()}
                  aria-label={t("campaigns.sequence.ai.improveLabel", { number })}
                  onClick={() => improve(index)}
                >
                  {improving === step.key ? t("campaigns.sequence.ai.improving") : t("campaigns.sequence.ai.improve")}
                </Button>
                <FormMessage className="self-center" error={note?.error} success={note?.success} />
              </div>
              {(index > 0 || variant.imageId) && (
                <div className="flex flex-wrap items-start gap-3">
                  <div className="grid gap-1.5 sm:w-72">
                    <Label htmlFor={`image-${variant.key}`}>{t("campaigns.sequence.meme", { number, letter: LETTERS[step.active] })}</Label>
                    <NativeSelect
                      id={`image-${variant.key}`}
                      value={variant.imageId ?? ""}
                      aria-describedby={`image-${variant.key}-help`}
                      onChange={(e) => updateVariant(index, { imageId: e.target.value || null })}
                    >
                      <option value="">{t("campaigns.sequence.noMeme")}</option>
                      {images.map((image) => (
                        <option key={image.id} value={image.id}>
                          {image.name}
                        </option>
                      ))}
                    </NativeSelect>
                    <p id={`image-${variant.key}-help`} className={index === 0 ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
                      {index === 0 ? t("campaigns.errors.meme_first_step") : images.length ? t("campaigns.sequence.memeHelp") : t("campaigns.sequence.memeEmpty")}
                    </p>
                  </div>
                  {variant.imageId && (
                    <MediaThumb key={variant.imageId} id={variant.imageId} alt={images.find((i) => i.id === variant.imageId)?.alt ?? ""} size={120} className="animate-pop" />
                  )}
                </div>
              )}
              <div className="grid gap-1.5 sm:max-w-72">
                <Label htmlFor={`insert-${step.key}`}>{t("campaigns.sequence.insert")}</Label>
                <NativeSelect
                  id={`insert-${step.key}`}
                  value=""
                  onChange={(e) => {
                    if (e.target.value) insertVariable(index, e.target.value);
                  }}
                >
                  <option value="">{t("campaigns.sequence.choose")}</option>
                  <optgroup label={t("campaigns.sequence.contactFields")}>
                    {CONTACT_FIELDS.map((f) => (
                      <option key={f} value={f}>
                        {t(`contacts.fields.${f}`)}
                      </option>
                    ))}
                  </optgroup>
                  {customKeys.length > 0 && (
                    <optgroup label={t("campaigns.sequence.customFields")}>
                      {customKeys.map((k) => (
                        <option key={k} value={k}>
                          {k}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  <option value="senderName">{t("campaigns.sequence.senderName")}</option>
                  <option value="aiLine">{t("campaigns.sequence.aiLine")}</option>
                </NativeSelect>
              </div>
            </li>
          );
        })}
      </ol>
      <p className="text-xs text-muted-foreground">{t("campaigns.sequence.syntaxHelp")}</p>
      <div className="flex flex-wrap items-center gap-3">
        {steps.length < MAX_STEPS && (
          <Button type="button" variant="secondary" onClick={() => setSteps([...steps, { key: newKey(), delayDays: 3, active: 0, variants: [{ key: newKey(), subject: "", body: "" }] }])}>
            {t("campaigns.sequence.addStep")}
          </Button>
        )}
        <Button pending={pending && !improving} type="button" onClick={save}>
          {pending && !improving ? t("common.saving") : t("campaigns.sequence.save")}
        </Button>
        <FormMessage error={message.error} success={message.success} />
      </div>

      <AlertDialog open={draft !== null} onOpenChange={(open) => !open && setDraft(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("campaigns.sequence.ai.replaceTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("campaigns.sequence.ai.replaceBody")}</AlertDialogDescription>
          </AlertDialogHeader>
          {draft?.value && (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" className="size-4 accent-[var(--brand-ink)]" checked={replaceValue} onChange={(e) => setReplaceValue(e.target.checked)} />
              {hasValue ? t("campaigns.sequence.ai.replaceValue") : t("campaigns.sequence.ai.addValue")}
            </label>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => draft && applyDraft(draft, replaceValue)}>{t("campaigns.sequence.ai.replace")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
