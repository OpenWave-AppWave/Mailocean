"use client";

import { useErrorText } from "@/lib/error-text";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { useFormatter, useTranslations } from "next-intl";
import dynamic from "next/dynamic";
import { AutoRefresh } from "@/components/auto-refresh";
import { useRouter } from "next/navigation";
import { type FormEvent, useCallback, useEffect, useState, useTransition } from "react";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { NativeSelect } from "@/components/native-select";
import { Textarea } from "@/components/textarea";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import type { MapsPlace } from "@/db/schema";
import type { MapsArea } from "@/lib/maps-areas";
import { MAX_MAPS_PLACES, mapsMaxUsd, mapsPlaces } from "@/lib/maps-cost";
import { type MapsFormInput, refreshMapsAction, startMapsAction } from "../actions";
import { AddToList, type Summary, SummaryText } from "../add-to-list";

// Leaflet touches `window` when imported.
const AreaMap = dynamic(() => import("./area-map"), { ssr: false, loading: () => <div className="h-72 rounded-md border sm:h-80" /> });

type Search = { id: string; terms: string[]; location: string; areas: number; status: "running" | "done" | "failed"; places: number; createdAt: string };
const STARS = ["", "three", "threeAndHalf", "four", "fourAndHalf"] as const;
const POLL_MS = 5000;

export function MapsFinder({ lists, searches, first }: { lists: { id: string; name: string }[]; searches: Search[]; first: { status: string; results: MapsPlace[] } | null }) {
  const t = useTranslations("prospects.maps");
  const errorText = useErrorText("prospects");
  const format = useFormatter();
  const router = useRouter();
  const [form, setForm] = useState({ terms: "", location: "", perTerm: "50", minStars: "" as (typeof STARS)[number], withWebsite: true, skipClosed: true, emails: true });
  const [areas, setAreas] = useState<MapsArea[]>([]);
  const [message, setMessage] = useState<{ error?: string; success?: string }>({});
  const [starting, startRun] = useTransition();
  const [activeId, setActiveId] = useState(searches[0]?.id ?? "");
  const [active, setActive] = useState<{ status: string; results: MapsPlace[] } | null>(first);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [summary, setSummary] = useState<Summary | null>(null);
  const [addedTo, setAddedTo] = useState("");
  const [adding, startAdding] = useLongTask();

  const input = (): MapsFormInput => ({
    terms: form.terms
      .split("\n")
      .map((v) => v.trim())
      .filter(Boolean),
    location: form.location.trim(),
    areas,
    perTerm: Math.min(200, Math.max(1, Math.round(Number(form.perTerm)) || 1)),
    minStars: form.minStars,
    withWebsite: form.withWebsite,
    skipClosed: form.skipClosed,
    emails: form.emails,
  });
  const estimate = mapsMaxUsd(input());
  const tooMany = mapsPlaces(input()) > MAX_MAPS_PLACES;

  const load = useCallback(
    async (id: string) => {
      const search = await refreshMapsAction(id);
      if (!search) return;
      setActive({ status: search.status, results: search.results });
      // The page (history, spend) changes only when the run ends.
      if (search.status !== "running") router.refresh();
    },
    [router],
  );

  const running = active?.status === "running";
  useEffect(() => {
    if (!running || !activeId) return;
    // Hidden tabs skip polls: each one asks Apify; the worker collects runs nobody watches.
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void load(activeId);
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [running, activeId, load, router]);

  const withEmail = active?.results.filter((p) => p.emails.length > 0) ?? [];

  return (
    <div className="grid gap-5">
      {/* Other searches running in parallel show up in the history twice a minute. */}
      {running && <AutoRefresh everyMs={30_000} />}
      <form
        className="glass-dense grid gap-4 rounded-lg p-5"
        aria-labelledby="maps-form"
        onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault();
          startRun(async () => {
            setMessage({});
            const result = await startMapsAction(input());
            if (!result.ok) return setMessage({ error: errorText(result.error) });
            setMessage({ success: t("started") });
            setActiveId(result.id);
            setActive({ status: "running", results: [] });
            router.refresh();
          });
        }}
      >
        <h2 id="maps-form" className="text-base font-semibold">
          {t("title")}
        </h2>
        <div className="grid items-start gap-4 sm:grid-cols-2">
          <Textarea id="maps-terms" label={t("terms")} help={t("termsHelp")} rows={3} maxLength={1100} required value={form.terms} onChange={(e) => setForm({ ...form, terms: e.target.value })} />
          <div className="grid gap-4">
            <Field
              id="maps-location"
              label={t("location")}
              help={t(areas.length > 0 ? "locationWithAreas" : "locationHelp")}
              required={areas.length === 0}
              maxLength={100}
              value={form.location}
              onChange={(e) => setForm({ ...form, location: e.target.value })}
            />
            <Field id="maps-per-term" label={t(areas.length > 0 ? "perTermArea" : "perTerm")} type="number" min={1} max={200} value={form.perTerm} onChange={(e) => setForm({ ...form, perTerm: e.target.value })} />
          </div>
        </div>
        <fieldset className="grid gap-2">
          <legend className="mb-2 text-sm font-medium">{t("areas")}</legend>
          <AreaMap areas={areas} onChange={setAreas} />
        </fieldset>
        <div className="grid gap-1.5 sm:max-w-xs">
          <Label htmlFor="maps-stars">{t("minStars")}</Label>
          <NativeSelect id="maps-stars" value={form.minStars} onChange={(e) => setForm({ ...form, minStars: e.target.value as (typeof STARS)[number] })}>
            {STARS.map((s) => (
              <option key={s} value={s}>
                {t(`stars.${s || "any"}`)}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="flex flex-wrap gap-x-5 gap-y-2">
          {(["withWebsite", "skipClosed", "emails"] as const).map((key) => (
            <label key={key} className="flex items-center gap-2 text-sm">
              <input type="checkbox" className="size-4 accent-[var(--brand-ink)]" checked={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.checked })} />
              {t(key)}
            </label>
          ))}
        </div>
        <p className="text-sm tabular-nums">{t("estimate", { usd: estimate.toFixed(2) })}</p>
        {tooMany && <p className="text-sm text-destructive">{t("tooMany", { max: MAX_MAPS_PLACES })}</p>}
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" pending={starting}>
            {t("run")}
          </Button>
          <FormMessage error={message.error} success={message.success} />
        </div>
      </form>

      {searches.length > 0 && (
        <section aria-labelledby="maps-results" className="glass-dense grid gap-4 rounded-lg p-5">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <h2 id="maps-results" className="text-base font-semibold">
              {t("results")}
            </h2>
            <div className="grid gap-1.5">
              <Label htmlFor="maps-search">{t("search")}</Label>
              <NativeSelect
                id="maps-search"
                value={activeId}
                onChange={(e) => {
                  setActiveId(e.target.value);
                  setActive(null);
                  setSelected(new Set());
                  setSummary(null);
                  void load(e.target.value);
                }}
              >
                {searches.map((s) => (
                  <option key={s.id} value={s.id}>
                    {[
                      s.terms.join(", "),
                      s.location,
                      s.areas > 0 && t("areaCount", { count: s.areas }),
                      format.dateTime(new Date(s.createdAt), { dateStyle: "short", timeStyle: "short" }),
                      t(`searchStatus.${s.status}`, { count: s.places }),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </option>
                ))}
              </NativeSelect>
            </div>
          </div>
          {!active ? null : active.status === "running" ? (
            <p role="status" className="flex items-center gap-2 text-sm text-text-secondary">
              {/* The dot pulses, not the text: fading text drops below the contrast minimum. */}
              <span aria-hidden className="size-2 animate-pulse rounded-full bg-[var(--brand)]" />
              {t("running")}
            </p>
          ) : active.status === "failed" ? (
            <p className="text-sm text-destructive">{t("failed")}</p>
          ) : active.results.length === 0 ? (
            <p className="text-sm text-text-secondary">{t("empty")}</p>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
                <span className="tabular-nums">{t("found", { count: active.results.length, emails: withEmail.length })}</span>
                {withEmail.length > 0 && (
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      className="size-4 accent-[var(--brand-ink)]"
                      checked={withEmail.slice(0, 100).every((p) => selected.has(p.placeId))}
                      onChange={(e) => setSelected(e.target.checked ? new Set(withEmail.slice(0, 100).map((p) => p.placeId)) : new Set())}
                    />
                    {t("selectWithEmail")}
                  </label>
                )}
              </div>
              <ul className="divide-y divide-border">
                {active.results.map((p) => (
                  <li key={p.placeId} className="flex items-start gap-3 py-2.5">
                    <input
                      type="checkbox"
                      aria-label={t("select", { name: p.name })}
                      className="mt-1 size-4 accent-[var(--brand-ink)]"
                      disabled={p.emails.length === 0}
                      checked={selected.has(p.placeId)}
                      onChange={(e) => {
                        const next = new Set(selected);
                        if (e.target.checked) next.add(p.placeId);
                        else next.delete(p.placeId);
                        setSelected(next);
                      }}
                    />
                    <div className="grid min-w-0 flex-1 gap-0.5">
                      <span className="truncate text-sm font-medium">{p.name}</span>
                      <span className="truncate text-xs text-text-secondary">
                        {[p.category, p.rating !== undefined ? `★ ${p.rating}${p.reviews !== undefined ? ` (${p.reviews})` : ""}` : null, p.city].filter(Boolean).join(" · ")}
                      </span>
                      <span className="truncate text-xs">{[p.website?.replace(/^https?:\/\//, "").replace(/\/$/, ""), p.phone, p.emails.join(", ") || t("noEmail")].filter(Boolean).join(" · ")}</span>
                    </div>
                  </li>
                ))}
              </ul>
              <AddToList
                id="maps"
                lists={lists}
                selected={selected.size}
                pending={adding}
                confirmTitle={t("confirmTitle", { count: selected.size })}
                confirmBody={t("confirmBody")}
                onAdd={(listId) =>
                  startAdding(async () => {
                    setMessage({});
                    const result = await runLong("addMaps", activeId, [...selected], listId);
                    if (!result.ok) return setMessage({ error: errorText(result.error) });
                    setSummary(result.summary);
                setAddedTo(listId);
                    setSelected(new Set());
                  })
                }
              />
              {summary && <SummaryText summary={summary} listId={addedTo} />}
            </>
          )}
        </section>
      )}
    </div>
  );
}
