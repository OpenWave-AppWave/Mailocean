"use client";

import { useErrorText } from "@/lib/error-text";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { type FormEvent, useCallback, useEffect, useRef, useState, useTransition } from "react";
import { FormMessage } from "@/components/form-message";
import { Gauge } from "@/components/gauge";
import { Textarea } from "@/components/textarea";
import { useToast } from "@/components/toast";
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { PERSONALIZATION_SOURCES } from "@/db/schema";
import { estimateLinesAction, listLinesAction, requestLinesAction, savePersonalizationAction, setLineAction } from "../actions";
import { SectionError, useSavedForm } from "@/components/save-bar";
import { SteadyList } from "@/components/steady-list";

type Page = NonNullable<Awaited<ReturnType<typeof listLinesAction>>>;
type Estimate = NonNullable<Awaited<ReturnType<typeof estimateLinesAction>>>;
type Filter = "all" | "pending" | "failed" | "edited";
type Source = (typeof PERSONALIZATION_SOURCES)[number];

const FILTERS: Filter[] = ["all", "failed", "edited", "pending"];
const POLL_MS = 5000;
// Ticking a source off and on again is no change.
const sortedSources = (v: { prompt: string; sources: Source[] }) => ({ prompt: v.prompt, sources: v.sources.toSorted() });

export function Personalization({
  campaignId,
  initial,
  apify,
  defaultInstruction,
}: {
  campaignId: string;
  initial: { prompt: string; sources: Source[]; page: Page };
  apify: boolean;
  defaultInstruction: string;
}) {
  const t = useTranslations("campaigns.personalization");
  const te = useErrorText("campaigns");
  const tc = useTranslations("common");
  const router = useRouter();
  const settings = useSavedForm({
    id: "personalization",
    label: t("title"),
    initial: { prompt: initial.prompt, sources: initial.sources },
    save: (input) => savePersonalizationAction(campaignId, input),
    project: sortedSources,
  });
  const { prompt, sources } = settings.value;
  const [message, setMessage] = useState<{ error?: string; success?: string }>({});
  const [data, setData] = useState(initial.page);
  const [filter, setFilter] = useState<Filter>("all");
  const [page, setPage] = useState(0);
  const [confirm, setConfirm] = useState<{ scope: "missing" | "all"; estimate: Estimate } | null>(null);
  const [busy, startBusy] = useTransition();

  // Loads overlap (a save's refresh, a filter click, the poll): only the newest answer may replace the list.
  const latest = useRef(0);
  const load = useCallback(
    async (f: Filter, p: number) => {
      const request = ++latest.current;
      const next = await listLinesAction(campaignId, f, p);
      if (next && request === latest.current) setData(next);
    },
    [campaignId],
  );

  const pending = data.counts.pending ?? 0;
  useEffect(() => {
    if (pending === 0) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void load(filter, page);
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [pending, filter, page, load]);

  const show = (f: Filter, p: number) => {
    setFilter(f);
    setPage(p);
    startBusy(() => load(f, p));
  };

  const ask = (scope: "missing" | "all") =>
    startBusy(async () => {
      setMessage({});
      const estimate = await estimateLinesAction(campaignId, scope);
      if (estimate) setConfirm({ scope, estimate });
    });

  const run = ({ scope, estimate }: NonNullable<typeof confirm>) =>
    startBusy(async () => {
      const result = await requestLinesAction(campaignId, scope, { contacts: estimate.contacts, maxUsd: estimate.maxUsd });
      setConfirm(null);
      if (!result.ok) return setMessage({ error: te(result.error) });
      setMessage({ success: t("queued", { count: result.queued }) });
      await load(filter, page);
      router.refresh();
    });

  const ready = data.counts.ready ?? 0;
  const failed = data.counts.failed ?? 0;
  const pages = Math.max(1, Math.ceil(data.total / 50));

  return (
    <div className="grid gap-5">
      <p className="text-sm text-text-secondary">{t("intro")}</p>
      <form
        className="grid gap-4"
        onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault();
          settings.submit();
        }}
      >
        <Textarea
          id="personalization-prompt"
          label={t("instruction")}
          help={t("instructionHelp")}
          rows={3}
          maxLength={1000}
          placeholder={defaultInstruction}
          value={prompt}
          onChange={(e) => settings.setValue({ sources, prompt: e.target.value })}
        />
        <fieldset className="grid gap-2">
          <legend className="mb-1 text-sm font-medium">{t("sources")}</legend>
          {PERSONALIZATION_SOURCES.map((source) => {
            const locked = source !== "website" && !apify;
            return (
              <label key={source} className={`flex items-start gap-2 text-sm ${locked ? "text-text-secondary" : ""}`}>
                <Checkbox
                  className="mt-0.5 size-4"
                  checked={sources.includes(source)}
                  disabled={locked}
                  onChange={(e) => settings.setValue({ prompt, sources: e.target.checked ? [...sources, source] : sources.filter((s) => s !== source) })}
                />
                <span>
                  {t(`source.${source}`)}
                  <span className="block text-xs text-text-secondary">{t(`sourceHelp.${source}`)}</span>
                </span>
              </label>
            );
          })}
          {!apify && <p className="text-xs text-text-secondary">{t("apifyMissing")}</p>}
        </fieldset>
        <div className="flex flex-wrap items-center gap-3">
          <Button pending={busy && !confirm} type="button" disabled={settings.dirty} onClick={() => ask("missing")}>
            {t("generate")}
          </Button>
          {data.total > 0 && (
            <Button type="button" variant="ghost" disabled={busy || settings.dirty} onClick={() => ask("all")}>
              {t("regenerateAll")}
            </Button>
          )}
          <FormMessage error={message.error} success={message.success} />
        </div>
        {settings.dirty && <p className="text-xs text-muted-foreground">{t("saveFirst")}</p>}
        <SectionError code={settings.error} />
      </form>

      <AlertDialog open={confirm !== null} onOpenChange={(open) => !open && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("confirmTitle", { count: confirm?.estimate.contacts ?? 0 })}</AlertDialogTitle>
            <AlertDialogDescription>{t("confirmBody")}</AlertDialogDescription>
          </AlertDialogHeader>
          {confirm && (
            <dl className="grid gap-1 text-sm">
              {Object.entries(confirm.estimate.lookups).map(([source, count]) => (
                <div key={source} className="flex justify-between gap-4">
                  <dt>{t(`source.${source}`)}</dt>
                  <dd className="tabular-nums">{t("lookups", { count })}</dd>
                </div>
              ))}
              <div className="flex justify-between gap-4 border-t border-border pt-2 font-medium">
                <dt>{t("maxCost")}</dt>
                <dd className="tabular-nums">${confirm.estimate.maxUsd.toFixed(2)}</dd>
              </div>
            </dl>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>{tc("cancel")}</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy || (confirm?.estimate.contacts ?? 0) === 0}
              onClick={(event) => {
                event.preventDefault();
                if (confirm) run(confirm);
              }}
            >
              {t("confirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <div className="grid gap-3">
        <p role="status" className="text-sm tabular-nums">
          {t("progress", { ready, pending, failed, audience: data.audience })}
          {data.spentUsd > 0 && <span className="ml-2 text-text-secondary">{t("spent", { usd: data.spentUsd.toFixed(2) })}</span>}
        </p>
        {pending > 0 && (
          <Gauge value={ready + failed} of={ready + failed + pending} />
        )}
        <div className="flex flex-wrap gap-2" role="group" aria-label={t("filterLabel")}>
          {FILTERS.map((f) => (
            <Button key={f} type="button" size="sm" variant={filter === f ? "secondary" : "ghost"} aria-pressed={filter === f} onClick={() => show(f, 0)}>
              {t(`filter.${f}`)}
            </Button>
          ))}
        </div>
        {data.rows.length === 0 ? (
          <p className="text-sm text-text-secondary">{data.total === 0 && filter === "all" ? t("empty") : t("emptyFilter")}</p>
        ) : (
          <SteadyList>
            <ul className="divide-y divide-border">
              {data.rows.map((row) => (
                <LineRow key={row.contactId} campaignId={campaignId} row={row} onChange={() => load(filter, page)} />
              ))}
            </ul>
          </SteadyList>
        )}
        {pages > 1 && (
          <div className="flex items-center gap-3 text-sm">
            <Button type="button" size="sm" variant="ghost" disabled={page === 0 || busy} onClick={() => show(filter, page - 1)}>
              {t("previous")}
            </Button>
            <span className="tabular-nums">{t("page", { page: page + 1, pages })}</span>
            <Button type="button" size="sm" variant="ghost" disabled={page + 1 >= pages || busy} onClick={() => show(filter, page + 1)}>
              {t("next")}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

function LineRow({ campaignId, row, onChange }: { campaignId: string; row: Page["rows"][number]; onChange: () => Promise<void> }) {
  const t = useTranslations("campaigns.personalization");
  const te = useErrorText("campaigns");
  const lineError = useErrorText("campaigns.personalization");
  const tc = useTranslations("common");
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(row.line ?? "");
  const [error, setError] = useState<string>();
  const [saving, startTransition] = useTransition();
  const [regenerating, startRegenerating] = useLongTask();
  const pending = saving || regenerating;
  const name = [row.firstName, row.lastName].filter(Boolean).join(" ") || row.email;
  const inputId = `line-${row.contactId}`;
  const toast = useToast();
  // The line as the question shows it: the list may be loaded again behind it.
  const [replaced, setReplaced] = useState("");
  const [asking, setAsking] = useState(false);
  const editButton = useRef<HTMLButtonElement>(null);
  const regenerateButton = useRef<HTMLButtonElement>(null);
  const regenerate = (replaces?: string) =>
    startRegenerating(async () => {
      setError(undefined);
      const result = await runLong("regenerateLine", campaignId, row.contactId, replaces);
      if (!result.ok && result.error !== "own_line") return setError(te(result.error));
      // The row shows the other line then, or is gone from this view.
      if (!result.ok) toast({ title: te(result.error), variant: "error" });
      await onChange();
    });

  return (
    <li className="grid gap-2 py-3 sm:grid-cols-[12rem_1fr]">
      <div className="min-w-0 text-sm">
        <p className="truncate font-medium">{name}</p>
        {row.company && <p className="truncate text-xs text-text-secondary">{row.company}</p>}
        <p className="truncate text-xs text-muted-foreground">{row.email}</p>
        {row.sources.length > 0 && (
          <p className="mt-1 flex flex-wrap gap-1">
            {row.sources.map((s) => (
              <Badge key={s} variant="outline">
                {t(`sourceShort.${s}`)}
              </Badge>
            ))}
          </p>
        )}
      </div>
      <div className="grid min-w-0 gap-2">
        {editing ? (
          <form
            className="grid gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              startTransition(async () => {
                const result = await setLineAction(campaignId, row.contactId, value);
                if (!result.ok) return setError(te(result.error));
                setError(undefined);
                await onChange();
                setEditing(false);
              });
            }}
          >
            <Textarea id={inputId} label={t("lineFor", { name })} rows={2} maxLength={300} value={value} onChange={(e) => setValue(e.target.value)} error={error} />
            <div className="flex gap-2">
              <Button pending={pending} type="submit" size="sm">
                {tc("save")}
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>
                {tc("cancel")}
              </Button>
            </div>
          </form>
        ) : (
          <>
            {row.status === "ready" ? (
              <p className="text-sm break-words">
                {row.line}
                {row.setBy === "member" && <span className="ml-2 text-xs text-text-secondary">{t("edited")}</span>}
              </p>
            ) : row.status === "pending" ? (
              <p className="text-sm text-text-secondary">{t("waiting")}</p>
            ) : (
              <p className="text-sm text-warning">{lineError(row.error ?? "ai_failed")}</p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                ref={editButton}
                aria-label={t("editFor", { name })}
                onClick={() => {
                  setValue(row.line ?? "");
                  setEditing(true);
                }}
              >
                {t("edit")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                pending={pending}
                aria-label={t("regenerateFor", { name })}
                disabled={row.status === "pending"}
                ref={regenerateButton}
                onClick={() => {
                  if (row.setBy !== "member") return regenerate();
                  setReplaced(row.line ?? "");
                  setAsking(true);
                }}
              >
                {t("regenerate")}
              </Button>
            </div>
            <AlertDialog open={asking} onOpenChange={setAsking}>
              <AlertDialogContent onCloseAutoFocus={() => (regenerating || row.status === "pending" ? editButton : regenerateButton).current?.focus()}>
                <AlertDialogHeader>
                  <AlertDialogTitle>{t("replaceTitle")}</AlertDialogTitle>
                  <AlertDialogDescription asChild>
                    <div className="grid gap-3">
                      <blockquote className="border-l-2 border-border pl-3 text-foreground [overflow-wrap:anywhere]">{replaced}</blockquote>
                      <p>{t("replaceBody")}</p>
                    </div>
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>{tc("cancel")}</AlertDialogCancel>
                  <AlertDialogAction variant="destructive" onClick={() => regenerate(replaced)}>
                    {t("replace")}
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
            {error && !editing && (
              <p role="alert" className="text-xs text-destructive">
                {error}
              </p>
            )}
          </>
        )}
      </div>
    </li>
  );
}
