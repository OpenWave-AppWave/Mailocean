"use client";

import { cn } from "cn";
import { ArrowDown, ArrowUp, GripVertical, ImageIcon } from "lucide-react";
import { useErrorText } from "@/lib/error-text";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, type KeyboardEvent, useMemo, useRef, useState, useTransition } from "react";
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
import { saveSequenceAction, saveTemplateAction,
  templateStepsAction, saveValueMessageAction } from "../actions";
import { LivePreview } from "./preview";
import { SectionError, useSavedForm } from "./save-bar";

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
/** What the server saves (and what counts as a change): no keys, no open variant. */
const toInput = (steps: Step[]) =>
  steps.map((s) => ({ id: s.id, delayDays: s.delayDays, variants: s.variants.map((v) => ({ id: v.id, subject: v.subject, body: v.body, imageId: v.imageId ?? null })) }));

export function SequenceEditor({
  campaignId,
  initialSteps,
  known,
  hasProduct,
  businessDays,
  images,
  hasValue,
  templates,
  mailboxes,
}: {
  campaignId: string;
  initialSteps: ServerStep[];
  known: string[];
  hasProduct: boolean;
  businessDays: boolean;
  images: { id: string; name: string; alt: string | null }[];
  /** The campaign already has a value message (feature 020): a draft replaces it only when asked to. */
  hasValue: boolean;
  templates: { id: string; name: string }[];
  /** The campaign's mailboxes, for the live preview's sender. */
  mailboxes: { id: string; email: string }[];
}) {
  const t = useTranslations();
  const router = useRouter();
  const editor = useSavedForm({
    id: "sequence",
    label: t("campaigns.sequence.title"),
    initial: fromServer(initialSteps),
    save: async (current) => {
      const result = await saveSequenceAction(campaignId, toInput(current));
      if (!result.ok) return result;
      // Same order and shape as sent: keep the editor's keys and open variants, take the new ids.
      const saved = fromServer(result.steps).map((s, i) => ({
        ...s,
        key: current[i]?.key ?? s.key,
        active: Math.min(current[i]?.active ?? 0, s.variants.length - 1),
        variants: s.variants.map((v, j) => ({ ...v, key: current[i]?.variants[j]?.key ?? v.key })),
      }));
      return { ok: true, saved };
    },
    project: toInput,
  });
  const steps = editor.value;
  const setSteps = editor.setValue;
  const [message, setMessage] = useState<{ error?: string; success?: string }>({});
  const [saving, startTransition] = useTransition();
  const [generating, startGenerating] = useLongTask();
  const pending = saving || generating;
  const errorText = useErrorText("campaigns");
  const [ai, setAi] = useState({ steps: 6, language: "pl" as "pl" | "en", tone: "direct" as Tone, personalLine: true });
  const [modes, setModes] = useState<Record<string, RewriteMode>>({});
  const [improving, setImproving] = useState<string | null>(null);
  const [stepNote, setStepNote] = useState<{ key: string; error?: string; success?: string } | null>(null);
  const [draft, setDraft] = useState<{ steps: Step[]; value: DraftValue | null } | null>(null);
  const [replaceValue, setReplaceValue] = useState(!hasValue);
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [overKey, setOverKey] = useState<string | null>(null);
  const [moved, setMoved] = useState("");
  const [templateId, setTemplateId] = useState("");
  const [confirmTemplate, setConfirmTemplate] = useState(false);
  const [naming, setNaming] = useState(false);
  const [templateName, setTemplateName] = useState("");
  const [templateError, setTemplateError] = useState<string>();
  const knownSet = useMemo(() => new Set(known), [known]);
  const builtIn: readonly string[] = [...CONTACT_FIELDS, ...SENDER_FIELDS, ...AI_FIELDS];
  const customKeys = known.filter((k) => !builtIn.includes(k));
  const lastField = useRef(new Map<string, { field: "subject" | "body"; at: number }>());
  const input = useMemo(() => toInput(steps), [steps]);
  const focusIndex = Math.max(0, steps.findIndex((s) => s.key === focusKey));
  const chosenTemplate = templates.find((tpl) => tpl.id === templateId) ?? templates[0];

  const update = (index: number, patch: Partial<Step>) => setSteps(steps.map((s, i) => (i === index ? { ...s, ...patch } : s)));
  const updateVariant = (index: number, patch: Partial<Variant>) => {
    const step = steps[index];
    update(index, { variants: step.variants.map((v, i) => (i === step.active ? { ...v, ...patch } : v)) });
  };
  /** Moves a step (buttons, keyboard or drag and drop) and announces where it went. */
  const moveTo = (from: number, to: number) => {
    if (from === to || to < 0 || to >= steps.length) return;
    const next = [...steps];
    const [step] = next.splice(from, 1);
    next.splice(to, 0, step);
    setSteps(next);
    setMoved(t("campaigns.sequence.timeline.moved", { from: from + 1, to: to + 1 }));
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
  /** Arrow keys, Home and End move between a step's variant tabs. */
  const tabKeys = (index: number) => (event: KeyboardEvent<HTMLDivElement>) => {
    const step = steps[index];
    const last = step.variants.length - 1;
    const next = { ArrowRight: step.active + 1, ArrowLeft: step.active - 1, Home: 0, End: last }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const active = (next + last + 1) % (last + 1);
    update(index, { active });
    document.getElementById(`tab-${step.variants[active].key}`)?.focus();
  };

  function writeDraft() {
    startGenerating(async () => {
      setMessage({});
      const result = await runLong("aiDraft", campaignId, ai);
      if (!result.ok) return setMessage({ error: errorText(result.error) });
      const drafted = {
        steps: result.steps.map((s) => ({ key: newKey(), delayDays: s.delayDays, active: 0, variants: s.variants.map((v) => ({ key: newKey(), ...v })) })),
        value: result.value,
      };
      setReplaceValue(!hasValue);
      if (steps.some((s) => s.variants.some((v) => v.body.trim() || v.subject.trim())) || (hasValue && result.value)) setDraft(drafted);
      else applyDraft(drafted, true);
    });
  }
  /** Rewrites the step's active variant in the editor; nothing is saved until the save bar saves it. */
  function improve(index: number) {
    const step = steps[index];
    const variant = step.variants[step.active] ?? step.variants[0];
    setImproving(step.key);
    setStepNote(null);
    startGenerating(async () => {
      const result = await runLong("aiRewriteStep", campaignId, { stepIndex: index, subject: variant.subject, body: variant.body, mode: modes[step.key] ?? "shorter" });
      setImproving(null);
      if (!result.ok) return setStepNote({ key: step.key, error: errorText(result.error) });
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
    // The value message is its own section and saves at once; the steps still wait for the save bar.
    startTransition(async () => {
      const saved = await saveValueMessageAction(campaignId, value);
      setMessage(saved.ok ? { success: t("campaigns.sequence.ai.insertedWithValue") } : { error: errorText(saved.error) });
      if (saved.ok) router.refresh();
    });
  };
  /** Replaces the editor's steps with the template's; memes no longer in the library are left out. */
  const applyTemplate = () => {
    if (!chosenTemplate) return;
    startTransition(async () => {
    const template = await templateStepsAction(chosenTemplate.id);
    if (!template) return setMessage({ error: t("campaigns.errors.not_found") });
    const library = new Set(images.map((i) => i.id));
    setSteps(
      template.steps.map((s, i) => ({
        key: newKey(),
        delayDays: i === 0 ? 0 : s.delayDays,
        active: 0,
        variants: s.variants.map((v) => ({ key: newKey(), subject: v.subject, body: v.body, imageId: i > 0 && v.imageId && library.has(v.imageId) ? v.imageId : null })),
      })),
    );
    setConfirmTemplate(false);
    setMessage({ success: t("campaigns.templates.applied", { name: chosenTemplate.name }) });
    });
  };
  const saveTemplate = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    startTransition(async () => {
      setTemplateError(undefined);
      const result = await saveTemplateAction(templateName, input);
      if (!result.ok) return setTemplateError(errorText(result.error));
      setNaming(false);
      setTemplateName("");
      setMessage({ success: t("campaigns.templates.saved") });
      router.refresh();
    });
  };

  // Days from launch to each step, for the timeline.
  const days = steps.map((_, i) => steps.slice(1, i + 1).reduce((sum, s) => sum + s.delayDays, 0));
  return (
    <div className="grid gap-5">
      <div className="grid items-start gap-4 @5xl/main:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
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
          <p className="text-xs text-muted-foreground">
            {hasProduct ? (
              t("campaigns.sequence.ai.help")
            ) : (
              <>
                {t("campaigns.sequence.ai.needsProduct")}{" "}
                <Link href={`/campaigns/${campaignId}/settings#settings-product`} className="font-medium text-foreground underline underline-offset-2">
                  {t("campaigns.nav.settings")}
                </Link>
              </>
            )}
          </p>
        </div>

        <div className="grid gap-3 rounded-md border border-border p-3">
          <p className="text-sm font-medium">{t("campaigns.templates.title")}</p>
          {chosenTemplate ? (
            <div className="flex flex-wrap items-end gap-2">
              <div className="grid min-w-0 flex-1 gap-1.5">
                <Label htmlFor="template-choice">{t("campaigns.templates.choose")}</Label>
                <NativeSelect id="template-choice" value={chosenTemplate.id} onChange={(e) => setTemplateId(e.target.value)}>
                  {templates.map((tpl) => (
                    <option key={tpl.id} value={tpl.id}>
                      {tpl.name}
                    </option>
                  ))}
                </NativeSelect>
              </div>
              <Button type="button" variant="secondary" onClick={() => setConfirmTemplate(true)}>
                {t("campaigns.templates.use")}
              </Button>
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">{t("campaigns.templates.none")}</p>
          )}
          <Button type="button" variant="ghost" className="justify-self-start" onClick={() => setNaming(true)}>
            {t("campaigns.templates.saveAs")}
          </Button>
        </div>
      </div>
      <FormMessage error={message.error} success={message.success} />

      <div className="grid items-start gap-5 @4xl/main:grid-cols-[minmax(0,1fr)_minmax(18rem,22rem)]">
        <div className="grid gap-4">
          <ol id="sequence-steps" aria-label={t("campaigns.sequence.timeline.label")} className="grid gap-4 scroll-mt-40">
            {steps.map((step, index) => {
              const variant = step.variants[step.active] ?? step.variants[0];
              const fieldKey = variant.id ?? variant.key;
              const number = index + 1;
              const subjectIssues = checkTemplate(variant.subject, knownSet).issues;
              const bodyIssues = checkTemplate(variant.body, knownSet).issues;
              const hints = scoreStep(variant, index);
              const note = stepNote?.key === step.key ? stepNote : null;
              const focused = index === focusIndex;
              return (
                <li
                  key={step.key}
                  className="relative ps-7"
                  onDragOver={(event) => {
                    if (!dragKey) return;
                    event.preventDefault();
                    setOverKey(step.key);
                  }}
                  onDrop={(event) => {
                    event.preventDefault();
                    if (dragKey) moveTo(steps.findIndex((s) => s.key === dragKey), index);
                    setDragKey(null);
                    setOverKey(null);
                  }}
                  onFocusCapture={() => setFocusKey(step.key)}
                  onPointerDownCapture={() => setFocusKey(step.key)}
                >
                  {/* The timeline: a line through the steps with a dot at each. */}
                  <span aria-hidden="true" className={cn("absolute start-[5px] top-0 w-px bg-border", index === steps.length - 1 ? "h-6" : "-bottom-4")} />
                  <span aria-hidden="true" className={cn("absolute start-0 top-4 size-[11px] rounded-full border-2 border-brand-ink", focused ? "bg-brand-ink" : "bg-card")} />
                  <div
                    className={cn(
                      "grid gap-3 rounded-md border p-4 transition-[border-color] duration-[120ms]",
                      overKey === step.key && dragKey !== step.key ? "border-brand-ink" : focused ? "border-input" : "border-border",
                      dragKey === step.key && "opacity-60",
                    )}
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      {/* Pointer only: the arrow buttons reorder from the keyboard. Only the handle drags, so text in the fields stays selectable. */}
                      <span
                        aria-hidden="true"
                        draggable
                        title={t("campaigns.sequence.timeline.drag")}
                        className="-ms-1 hidden cursor-grab rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground active:cursor-grabbing md:inline-flex"
                        onDragStart={(event) => {
                          const card = event.currentTarget.closest("li");
                          if (card) event.dataTransfer.setDragImage(card, 24, 24);
                          event.dataTransfer.effectAllowed = "move";
                          event.dataTransfer.setData("text/plain", step.key);
                          setDragKey(step.key);
                        }}
                        onDragEnd={() => {
                          setDragKey(null);
                          setOverKey(null);
                        }}
                      >
                        <GripVertical className="size-4" />
                      </span>
                      <h4 className="text-sm font-semibold">{t("campaigns.sequence.step", { number })}</h4>
                      <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-text-secondary tabular-nums">
                        {index === 0
                          ? t("campaigns.sequence.timeline.start")
                          : t(businessDays ? "campaigns.sequence.timeline.afterBusiness" : "campaigns.sequence.timeline.after", { count: step.delayDays, day: days[index] })}
                      </span>
                      {variant.imageId && <MediaThumb key={variant.imageId} id={variant.imageId} alt="" size={28} />}
                      <div className="ms-auto flex gap-1">
                        <Button type="button" size="icon-sm" variant="ghost" disabled={index === 0} onClick={() => moveTo(index, index - 1)} aria-label={t("campaigns.sequence.moveUp", { number })}>
                          <ArrowUp />
                        </Button>
                        <Button
                          type="button"
                          size="icon-sm"
                          variant="ghost"
                          disabled={index === steps.length - 1}
                          onClick={() => moveTo(index, index + 1)}
                          aria-label={t("campaigns.sequence.moveDown", { number })}
                        >
                          <ArrowDown />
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
                    <div className="flex flex-wrap items-center gap-1">
                      <div role="tablist" aria-label={t("campaigns.sequence.variants", { number })} className="flex flex-wrap gap-1" onKeyDown={tabKeys(index)}>
                        {step.variants.map((v, vi) => (
                          <Button
                            key={v.key}
                            id={`tab-${v.key}`}
                            type="button"
                            role="tab"
                            size="sm"
                            variant={vi === step.active ? "default" : "secondary"}
                            aria-selected={vi === step.active}
                            aria-controls={`panel-${step.key}`}
                            tabIndex={vi === step.active ? 0 : -1}
                            onClick={() => update(index, { active: vi })}
                          >
                            {t("campaigns.sequence.variant", { letter: LETTERS[vi] })}
                            {v.imageId && <ImageIcon aria-label={t("campaigns.sequence.hasMeme")} />}
                          </Button>
                        ))}
                      </div>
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
                    <div role="tabpanel" id={`panel-${step.key}`} aria-labelledby={`tab-${variant.key}`} className="grid gap-3">
                      <Field
                        id={`subject-${fieldKey}`}
                        label={t("campaigns.sequence.subject", { number, letter: LETTERS[step.active] })}
                        help={index === 0 ? undefined : t("campaigns.sequence.subjectFollowUp")}
                        error={subjectIssues.length ? issueText(subjectIssues) : undefined}
                        maxLength={200}
                        value={variant.subject}
                        onChange={(e) => updateVariant(index, { subject: e.target.value })}
                        onSelect={remember(variant.key, "subject")}
                      />
                      <Textarea
                        id={`body-${fieldKey}`}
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
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
          <p aria-live="polite" className="sr-only">
            {moved}
          </p>
          <p className="text-xs text-muted-foreground">{t("campaigns.sequence.syntaxHelp")}</p>
          {steps.length < MAX_STEPS && (
            <Button
              type="button"
              variant="secondary"
              className="justify-self-start"
              onClick={() => setSteps([...steps, { key: newKey(), delayDays: 3, active: 0, variants: [{ key: newKey(), subject: "", body: "" }] }])}
            >
              {t("campaigns.sequence.addStep")}
            </Button>
          )}
          <SectionError code={editor.error} />
        </div>

        <aside aria-labelledby="live-preview" className="grid gap-3 rounded-md bg-muted p-4 @4xl/main:sticky @4xl/main:top-36">
          <LivePreview campaignId={campaignId} mailboxes={mailboxes} steps={input} focus={{ step: focusIndex, variant: steps[focusIndex]?.active ?? 0 }} />
        </aside>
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

      <AlertDialog open={confirmTemplate} onOpenChange={setConfirmTemplate}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("campaigns.templates.replaceTitle", { name: chosenTemplate?.name ?? "" })}</AlertDialogTitle>
            <AlertDialogDescription>{t("campaigns.templates.replaceBody")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={applyTemplate}>{t("campaigns.templates.use")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={naming}
        onOpenChange={(open) => {
          setNaming(open);
          setTemplateError(undefined);
        }}
      >
        <AlertDialogContent>
          <form className="grid gap-4" onSubmit={saveTemplate}>
            <AlertDialogHeader>
              <AlertDialogTitle>{t("campaigns.templates.saveTitle")}</AlertDialogTitle>
              <AlertDialogDescription>{t("campaigns.templates.saveBody")}</AlertDialogDescription>
            </AlertDialogHeader>
            <Field
              id="template-name"
              label={t("campaigns.templates.name")}
              required
              maxLength={100}
              value={templateName}
              error={templateError}
              onChange={(e) => setTemplateName(e.target.value)}
            />
            <AlertDialogFooter>
              <AlertDialogCancel type="button">{t("common.cancel")}</AlertDialogCancel>
              <Button type="submit" pending={pending}>
                {t("campaigns.templates.saveButton")}
              </Button>
            </AlertDialogFooter>
          </form>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
