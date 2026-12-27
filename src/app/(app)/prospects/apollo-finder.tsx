"use client";

import { useErrorText } from "@/lib/error-text";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { useTranslations } from "next-intl";
import { type FormEvent, useRef, useState } from "react";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { Textarea } from "@/components/textarea";
import { Button } from "@/components/ui/button";
import { EMAIL_STATUSES, EMPLOYEE_RANGES, SENIORITIES } from "@/lib/apollo-filters";
import { type FilterInput } from "./actions";
import { AddToList, type Summary, SummaryText } from "./add-to-list";
import { Checkbox } from "@/components/ui/checkbox";

type Person = { id: string; firstName: string; lastName: string; title: string | null; company: string | null; hasEmail: boolean; saved: boolean };

const split = (value: string) =>
  value
    .split(/[,\n]/)
    .map((v) => v.trim())
    .filter(Boolean);
const number = (value: string) => (value.trim() === "" ? null : Math.max(0, Math.round(Number(value))) || null);

export function ApolloFinder({ lists }: { lists: { id: string; name: string }[] }) {
  const t = useTranslations("prospects.apollo");
  const tp = useTranslations("prospects");
  const errorText = useErrorText("prospects");
  const [form, setForm] = useState({
    titles: "",
    similarTitles: true,
    seniorities: [] as string[],
    personLocations: "",
    companyLocations: "Poland",
    employeeRanges: [] as string[],
    revenueMin: "",
    revenueMax: "",
    industries: "",
    keywords: "",
    technologies: "",
    domains: "",
    excludeDomains: "",
    emailStatuses: ["verified"] as string[],
  });
  const [results, setResults] = useState<{ people: Person[]; total: number; page: number } | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string>();
  const [summary, setSummary] = useState<Summary | null>(null);
  const [addedTo, setAddedTo] = useState("");
  const [searching, startSearch] = useLongTask();
  /** The purchase under way: kept when its answer was lost, so asking again for the same people does not buy them twice. */
  const order = useRef<{ id: string; what: string } | null>(null);
  const [adding, startAdding] = useLongTask();

  const filters = (): FilterInput => ({
    titles: split(form.titles),
    similarTitles: form.similarTitles,
    seniorities: form.seniorities as FilterInput["seniorities"],
    personLocations: split(form.personLocations),
    companyLocations: split(form.companyLocations),
    employeeRanges: form.employeeRanges as FilterInput["employeeRanges"],
    revenueMin: number(form.revenueMin),
    revenueMax: number(form.revenueMax),
    industries: split(form.industries),
    keywords: form.keywords.trim(),
    technologies: split(form.technologies),
    domains: split(form.domains),
    excludeDomains: split(form.excludeDomains),
    emailStatuses: form.emailStatuses as FilterInput["emailStatuses"],
  });

  const search = (page: number, keepSummary = false) =>
    startSearch(async () => {
      if (!keepSummary) {
        setError(undefined);
        setSummary(null);
      }
      const result = await runLong("searchApollo", filters(), page);
      if (!result.ok) return setError(errorText(result.error));
      setResults({ people: result.people, total: result.total, page });
      setSelected(new Set());
    });

  const toggle = (key: "seniorities" | "employeeRanges" | "emailStatuses", value: string, on: boolean) =>
    setForm({ ...form, [key]: on ? [...form[key], value] : form[key].filter((v) => v !== value) });

  const pages = results ? Math.min(500, Math.ceil(results.total / 100)) : 0;
  const choosable = results?.people.filter((p) => !p.saved && p.hasEmail) ?? [];

  return (
    <div className="grid max-w-work gap-10">
      <form
        className="surface-panel grid gap-4 p-5"
        aria-labelledby="apollo-filters"
        onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault();
          search(1);
        }}
      >
        <h2 id="apollo-filters" className="text-base font-medium">
          {t("filters")}
        </h2>
        <p className="text-xs text-text-secondary">{t("filtersHelp")}</p>
        <div className="grid items-start gap-4 sm:grid-cols-2">
          <Textarea id="apollo-titles" label={t("titles")} help={t("listHelp")} rows={2} maxLength={2000} value={form.titles} onChange={(e) => setForm({ ...form, titles: e.target.value })} />
          <Textarea id="apollo-keywords" label={t("keywords")} rows={2} maxLength={200} value={form.keywords} onChange={(e) => setForm({ ...form, keywords: e.target.value })} />
        </div>
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={form.similarTitles} onChange={(e) => setForm({ ...form, similarTitles: e.target.checked })} />
          {t("similarTitles")}
        </label>
        <fieldset className="grid gap-2">
          <legend className="mb-1 text-sm font-medium">{t("seniority")}</legend>
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            {SENIORITIES.map((s) => (
              <label key={s} className="flex items-center gap-2 text-sm">
                <Checkbox checked={form.seniorities.includes(s)} onChange={(e) => toggle("seniorities", s, e.target.checked)} />
                {t(`seniorities.${s}`)}
              </label>
            ))}
          </div>
        </fieldset>
        <div className="grid items-start gap-4 sm:grid-cols-2">
          <Field id="apollo-person-locations" label={t("personLocations")} help={t("locationHelp")} maxLength={500} value={form.personLocations} onChange={(e) => setForm({ ...form, personLocations: e.target.value })} />
          <Field id="apollo-company-locations" label={t("companyLocations")} help={t("locationHelp")} maxLength={500} value={form.companyLocations} onChange={(e) => setForm({ ...form, companyLocations: e.target.value })} />
        </div>
        <fieldset className="grid gap-2">
          <legend className="mb-1 text-sm font-medium">{t("employees")}</legend>
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            {EMPLOYEE_RANGES.map((r) => (
              <label key={r} className="flex items-center gap-2 text-sm tabular-nums">
                <Checkbox checked={form.employeeRanges.includes(r)} onChange={(e) => toggle("employeeRanges", r, e.target.checked)} />
                {r === "10001,1000000" ? "10 000+" : r.replace(",", "–")}
              </label>
            ))}
          </div>
        </fieldset>
        <div className="grid items-start gap-4 sm:grid-cols-2">
          <Field id="apollo-revenue-min" label={t("revenueMin")} inputMode="numeric" maxLength={13} value={form.revenueMin} onChange={(e) => setForm({ ...form, revenueMin: e.target.value })} />
          <Field id="apollo-revenue-max" label={t("revenueMax")} inputMode="numeric" maxLength={13} value={form.revenueMax} onChange={(e) => setForm({ ...form, revenueMax: e.target.value })} />
          <Field id="apollo-industries" label={t("industries")} help={t("industriesHelp")} maxLength={1000} value={form.industries} onChange={(e) => setForm({ ...form, industries: e.target.value })} />
          <Field id="apollo-technologies" label={t("technologies")} help={t("technologiesHelp")} maxLength={1000} value={form.technologies} onChange={(e) => setForm({ ...form, technologies: e.target.value })} />
          <Textarea id="apollo-domains" label={t("domains")} help={t("domainsHelp")} rows={2} maxLength={20000} value={form.domains} onChange={(e) => setForm({ ...form, domains: e.target.value })} />
          <Textarea id="apollo-exclude" label={t("excludeDomains")} help={t("domainsHelp")} rows={2} maxLength={20000} value={form.excludeDomains} onChange={(e) => setForm({ ...form, excludeDomains: e.target.value })} />
        </div>
        <fieldset className="grid gap-2">
          <legend className="mb-1 text-sm font-medium">{t("emailStatus")}</legend>
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            {EMAIL_STATUSES.map((s) => (
              <label key={s} className="flex items-center gap-2 text-sm">
                <Checkbox checked={form.emailStatuses.includes(s)} onChange={(e) => toggle("emailStatuses", s, e.target.checked)} />
                {t(`emailStatuses.${s.replace(/ /g, "_")}`)}
              </label>
            ))}
          </div>
        </fieldset>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" pending={searching}>
            {t("search")}
          </Button>
          <FormMessage error={error} />
        </div>
      </form>

      {results && (
        <section aria-labelledby="apollo-results" className="grid gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 id="apollo-results" className="text-base font-medium">
              {t("results", { count: results.total })}
            </h2>
            {choosable.length > 0 && (
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={choosable.every((p) => selected.has(p.id))}
                  onChange={(e) => setSelected(e.target.checked ? new Set(choosable.map((p) => p.id)) : new Set())}
                />
                {t("selectPage")}
              </label>
            )}
          </div>
          {results.people.length === 0 ? (
            <p className="text-sm text-text-secondary">{t("empty")}</p>
          ) : (
            <ul className="divide-y divide-border">
              {results.people.map((p) => (
                <li key={p.id} className="flex items-center gap-3 py-2.5">
                  <Checkbox
                    aria-label={t("select", { name: `${p.firstName} ${p.lastName}` })}
                    disabled={p.saved || !p.hasEmail}
                    checked={selected.has(p.id)}
                    onChange={(e) => {
                      const next = new Set(selected);
                      if (e.target.checked) next.add(p.id);
                      else next.delete(p.id);
                      setSelected(next);
                    }}
                  />
                  <div className="grid min-w-0 flex-1 gap-0.5 sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)_minmax(0,14rem)] sm:gap-4">
                    <span className="truncate text-sm font-medium">
                      {p.firstName} {p.lastName}
                    </span>
                    <span className="truncate text-sm text-text-secondary">{p.title ?? "—"}</span>
                    <span className="truncate text-sm">{p.company ?? "—"}</span>
                  </div>
                  <span className="shrink-0 text-xs text-text-secondary">{p.saved ? t("saved") : p.hasEmail ? t("hasEmail") : t("noEmail")}</span>
                </li>
              ))}
            </ul>
          )}
          {pages > 1 && (
            <div className="flex items-center gap-3 text-sm">
              <Button type="button" size="sm" variant="ghost" disabled={results.page <= 1 || searching} onClick={() => search(results.page - 1)}>
                {tp("previous")}
              </Button>
              <span className="tabular-nums">{tp("page", { page: results.page, pages })}</span>
              <Button type="button" size="sm" variant="ghost" disabled={results.page >= pages || searching} onClick={() => search(results.page + 1)}>
                {tp("next")}
              </Button>
            </div>
          )}
          <AddToList
            id="apollo"
            lists={lists}
            selected={selected.size}
            pending={adding}
            confirmTitle={t("confirmTitle", { count: selected.size })}
            confirmBody={t("confirmBody", { count: selected.size })}
            onAdd={(listId) =>
              startAdding(async () => {
                setError(undefined);
                const what = [listId, ...[...selected].sort()].join();
                if (order.current?.what !== what) order.current = { id: crypto.randomUUID(), what };
                const result = await runLong("addApollo", [...selected], listId, order.current.id);
                if (result.ok || !/^(network$|http_)/.test(result.error)) order.current = null;
                if (!result.ok) return setError(errorText(result.error));
                setSummary(result.summary);
                setSelected(new Set());
                setAddedTo(listId);
                if (result.summary.error) setError(errorText(result.summary.error));
                search(results.page, true);
              })
            }
          />
          {summary && <SummaryText summary={summary} listId={addedTo} />}
        </section>
      )}
    </div>
  );
}
