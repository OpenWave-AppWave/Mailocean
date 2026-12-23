"use client";

import { useTranslations } from "next-intl";
import { useErrorText } from "@/lib/error-text";
import { useRouter } from "next/navigation";
import { createContext, type ReactNode, type RefObject, useContext, useEffect, useMemo, useRef, useState, useTransition } from "react";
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

type Outcome = { ok: boolean; error?: string };
/** One form on the page: the bar saves and discards it. */
type Slot = { save: () => Promise<Outcome>; discard: () => void };
type Actions = {
  register: (id: string, slot: RefObject<Slot>) => () => void;
  setDirty: (id: string, dirty: boolean, label: string) => void;
  saveAll: () => Promise<boolean>;
  /** Saves every changed form, showing progress in the bar (a form submitted with Enter). */
  submit: () => void;
};

const ActionsContext = createContext<Actions | null>(null);
type Section = { id: string; label: string };
const StateContext = createContext<{ dirty: Section[]; errors: Record<string, string> }>({ dirty: [], errors: {} });

/** Where the forms' error codes are explained: `<area>.errors.<code>`. */
const AreaContext = createContext("campaigns");

/** Shares one save bar between every form of a page, and warns before leaving with unsaved changes. */
export function SaveProvider({ children, area = "campaigns" }: { children: ReactNode; area?: string }) {
  const t = useTranslations("campaigns");
  const errorText = useErrorText(area);
  const router = useRouter();
  const slots = useRef(new Map<string, RefObject<Slot>>());
  const [dirty, setDirtySections] = useState<Section[]>([]);
  const dirtyRef = useRef(dirty);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failedLabels, setFailedLabels] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState(false);
  const [pending, start] = useTransition();
  const [leaving, setLeaving] = useState<string | null>(null);

  useEffect(() => {
    dirtyRef.current = dirty;
  }, [dirty]);

  const actions = useMemo<Actions>(() => {
    const saveAll = async () => {
      const failed: Record<string, string> = {};
      const labels: Record<string, string> = {};
      let changed = false;
      // One after another, in the order the forms became dirty: the outcome of each stays clear.
      for (const { id, label } of dirtyRef.current) {
        labels[id] = label;
        const slot = slots.current.get(id)?.current;
        if (!slot) continue;
        const result = await slot.save();
        if (result.ok) changed = true;
        else failed[id] = result.error ?? "generic";
      }
      setErrors(failed);
      setFailedLabels(labels);
      if (changed) router.refresh();
      const ok = Object.keys(failed).length === 0;
      setSaved(ok);
      return ok;
    };
    return {
      register: (id, slot) => {
        slots.current.set(id, slot);
        return () => {
          slots.current.delete(id);
        };
      },
      setDirty: (id, on, label) => {
        setDirtySections((sections) => {
          const present = sections.some((s) => s.id === id);
          if (on) return present ? sections : [...sections, { id, label }];
          return present ? sections.filter((s) => s.id !== id) : sections;
        });
        if (on) setSaved(false);
        else setErrors((current) => (id in current ? Object.fromEntries(Object.entries(current).filter(([key]) => key !== id)) : current));
      },
      saveAll,
      submit: () => start(async () => void (await saveAll())),
    };
  }, [router]);

  useEffect(() => {
    if (!saved) return;
    const timer = setTimeout(() => setSaved(false), 5000);
    return () => clearTimeout(timer);
  }, [saved]);

  const unsaved = dirty.length > 0;
  useEffect(() => {
    if (!unsaved) return;
    const beforeUnload = (event: BeforeUnloadEvent) => event.preventDefault();
    // In-app links: Next.js handles their clicks in React, so stop them here first (capture on window).
    const click = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!(link instanceof HTMLAnchorElement) || link.target === "_blank" || link.hasAttribute("download")) return;
      const url = new URL(link.href);
      // "//host" paths would be read as another site by the router.
      if (url.origin !== location.origin || url.pathname.startsWith("//") || (url.pathname === location.pathname && url.search === location.search)) return;
      event.preventDefault();
      event.stopPropagation();
      setLeaving(url.pathname + url.search + url.hash);
    };
    window.addEventListener("beforeunload", beforeUnload);
    window.addEventListener("click", click, true);
    return () => {
      window.removeEventListener("beforeunload", beforeUnload);
      window.removeEventListener("click", click, true);
    };
  }, [unsaved]);

  const discard = () => {
    for (const { id } of dirtyRef.current) slots.current.get(id)?.current.discard();
    setErrors({});
  };
  const failed = Object.entries(errors);

  return (
    <AreaContext value={area}>
    <ActionsContext value={actions}>
      <StateContext value={{ dirty, errors }}>
        {children}
        <section aria-label={t("saveBar.label")} className="sticky bottom-4 z-20 mt-5 empty:hidden">
          {(unsaved || failed.length > 0 || saved) && (
            <div className="surface-float grid gap-2 px-4 py-3">
              <div className="flex flex-wrap items-center gap-3">
                <p className="min-w-0 flex-1 text-sm font-medium">
                  {unsaved ? (
                    <>
                      {t("saveBar.unsaved")}
                      <span className="ml-2 font-normal text-text-secondary">{dirty.map((s) => s.label).join(", ")}</span>
                    </>
                  ) : null}
                </p>
                <p role="status" className="text-sm text-success">
                  {saved && !unsaved ? t("saved") : null}
                </p>
                {unsaved && (
                  <div className="flex gap-2">
                    <Button type="button" variant="ghost" disabled={pending} onClick={discard}>
                      {t("saveBar.discard")}
                    </Button>
                    <Button type="button" pending={pending} onClick={actions.submit}>
                      {pending ? t("saveBar.saving") : t("saveBar.save")}
                    </Button>
                  </div>
                )}
              </div>
              {failed.length > 0 && (
                <ul role="alert" className="grid gap-1 text-sm text-destructive">
                  {failed.map(([id, code]) => (
                    <li key={id}>
                      {failedLabels[id]}: {errorText(code)}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </section>

        <AlertDialog open={leaving !== null} onOpenChange={(open) => !open && setLeaving(null)}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t("saveBar.leaveTitle")}</AlertDialogTitle>
              <AlertDialogDescription>{t("saveBar.leaveBody", { sections: dirty.map((s) => s.label).join(", ") })}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t("saveBar.stay")}</AlertDialogCancel>
              <Button
                type="button"
                variant="ghost"
                className="text-destructive"
                onClick={() => {
                  const href = leaving;
                  discard();
                  setLeaving(null);
                  if (href) router.push(href);
                }}
              >
                {t("saveBar.leave")}
              </Button>
              <AlertDialogAction
                disabled={pending}
                onClick={(event) => {
                  event.preventDefault();
                  const href = leaving;
                  start(async () => {
                    const ok = await actions.saveAll();
                    setLeaving(null);
                    if (ok && href) router.push(href);
                  });
                }}
              >
                {t("saveBar.saveAndLeave")}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </StateContext>
    </ActionsContext>
    </AreaContext>
  );
}

const whole = (value: unknown) => value;

/** True while any form on the page has unsaved changes. */
export function useUnsaved() {
  return useContext(StateContext).dirty.length > 0;
}

/**
 * A form's values with the saved baseline: reports dirty state to the save bar, which calls `save` and `discard`.
 * `project` picks what counts as a change (UI-only fields such as the open variant are left out).
 */
export function useSavedForm<T>({
  id,
  label,
  initial,
  save,
  project = whole,
}: {
  id: string;
  label: string;
  initial: T;
  save: (value: T) => Promise<({ ok: true } & { saved?: T }) | { ok: false; error: string }>;
  project?: (value: T) => unknown;
}) {
  const actions = useContext(ActionsContext);
  if (!actions) throw new Error("useSavedForm needs a SaveProvider");
  const { errors } = useContext(StateContext);
  const [saved, setSaved] = useState(initial);
  const [value, setValue] = useState(initial);
  const savedJson = useMemo(() => JSON.stringify(project(saved)), [saved, project]);
  const dirty = JSON.stringify(project(value)) !== savedJson;
  // Server data changed elsewhere (an AI draft saved the value message, another tab saved): a clean form shows it.
  const initialJson = JSON.stringify(project(initial));
  const [seen, setSeen] = useState(initialJson);
  if (initialJson !== seen) {
    setSeen(initialJson);
    if (!dirty && initialJson !== savedJson) {
      setSaved(initial);
      setValue(initial);
    }
  }
  const slot = useRef<Slot>({ save: async () => ({ ok: true }), discard: () => {} });

  useEffect(() => {
    slot.current = {
      save: async () => {
        const result = await save(value);
        if (!result.ok) return result;
        const next = result.saved ?? value;
        setSaved(next);
        // Edits made while saving stay (and stay unsaved).
        setValue((current) => (current === value ? next : current));
        return result;
      },
      discard: () => setValue(saved),
    };
  });
  useEffect(() => actions.register(id, slot), [actions, id]);
  useEffect(() => actions.setDirty(id, dirty, label), [actions, id, dirty, label]);
  useEffect(() => () => actions.setDirty(id, false, ""), [actions, id]);

  return { value, setValue, dirty, error: errors[id], submit: actions.submit };
}

/** A form's save error, next to its fields (the bar announces it). */
export function SectionError({ code }: { code?: string }) {
  const errorText = useErrorText(useContext(AreaContext));
  return code ? <p className="text-sm text-destructive">{errorText(code)}</p> : null;
}
