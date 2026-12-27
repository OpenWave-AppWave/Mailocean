"use client";

import { Radio } from "@/components/ui/checkbox";
import { useErrorText } from "@/lib/error-text";
import { runLong } from "@/lib/run-long";
import { useTranslations } from "next-intl";
import Link from "next/link";
import Papa from "papaparse";
import { useEffect, useRef, useState } from "react";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { NativeSelect } from "@/components/native-select";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  decodeCsv,
  guessField,
  MAX_CHUNK_ROWS,
  MAX_CUSTOM_FIELDS,
  MAX_IMPORT_ROWS,
  MAX_VALUE_LENGTH,
  normaliseKey,
  STANDARD_FIELDS,
  type StandardField,
} from "@/lib/contact-import";
import { finishImportAction, startImportAction } from "../actions";

const MAX_FILE_BYTES = 20 * 1024 * 1024;
// Server Actions accept 1 MB bodies; stay well below.
const MAX_CHUNK_JSON = 512 * 1024;
const SHOWN_SKIPS = 200;

type Mapping = "skip" | `std:${StandardField}` | `custom:${string}`;
type Parsed = { fileName: string; header: string[]; rows: string[][]; mapping: Mapping[] };
type Summary = { created: number; updated: number; invalid: number; skipped: { line: number; email: string; reason: string }[] };

function initialMapping(header: string[]): Mapping[] {
  const used = new Set<string>();
  return header.map((h) => {
    const guess = guessField(h);
    const mapping: Mapping = !guess ? "skip" : guess.kind === "standard" ? `std:${guess.field}` : `custom:${guess.key}`;
    if (mapping === "skip" || used.has(mapping)) return "skip";
    used.add(mapping);
    return mapping;
  });
}

export function ImportWizard({ lists }: { lists: { id: string; name: string }[] }) {
  const t = useTranslations();
  const errorText = useErrorText("contacts");
  const [parsed, setParsed] = useState<Parsed | null>(null);
  const [target, setTarget] = useState<"new" | "existing">(lists.length ? "existing" : "new");
  const [listId, setListId] = useState(lists[0]?.id ?? "");
  const [newListName, setNewListName] = useState("");
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [summary, setSummary] = useState<Summary & { listId: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  // A file picked before hydration (slow connection) fired no handler: read it once the page is interactive.
  useEffect(() => {
    const file = fileRef.current?.files?.[0];
    if (file) void readFile(file);
    // Mount only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function readFile(file: File | undefined) {
    setError(null);
    setParsed(null);
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) return setError(t("contacts.import.errors.file_too_large"));
    const text = decodeCsv(new Uint8Array(await file.arrayBuffer()));
    const { data } = Papa.parse<string[]>(text, { skipEmptyLines: "greedy" });
    const [header, ...rows] = data;
    if (!header || rows.length === 0) return setError(t("contacts.import.errors.empty_file"));
    if (rows.length > MAX_IMPORT_ROWS) return setError(t("contacts.import.errors.too_many_rows", { max: MAX_IMPORT_ROWS }));
    setParsed({ fileName: file.name.slice(0, 255), header, rows, mapping: initialMapping(header) });
    setNewListName(file.name.replace(/\.[^.]+$/, "").slice(0, 100));
  }

  const mapping = parsed?.mapping ?? [];
  const emailColumn = mapping.indexOf("std:email");
  const customCount = mapping.filter((m) => m.startsWith("custom:")).length;
  const duplicateTarget = mapping.some((m, i) => m !== "skip" && mapping.indexOf(m) !== i);

  function toRow(cells: string[], index: number) {
    const row: Record<string, unknown> & { custom: Record<string, string> } = { line: index + 2, email: "", custom: {} };
    mapping.forEach((m, column) => {
      const value = (cells[column] ?? "").trim().slice(0, MAX_VALUE_LENGTH).toWellFormed();
      if (m === "skip" || !value) return;
      if (m.startsWith("std:")) row[m.slice(4)] = value;
      else row.custom[m.slice(7)] = value;
    });
    return row;
  }

  async function runImport() {
    if (!parsed) return;
    setError(null);
    // Takes the button away at once, so a second press starts no second import.
    setProgress({ done: 0, total: parsed.rows.length });
    const started = await startImportAction({
      fileName: parsed.fileName,
      ...(target === "new" ? { newListName: newListName.trim() } : { listId }),
    }).catch(() => ({ ok: false, error: "network" }) as const);
    if (!started.ok) {
      setProgress(null);
      return setError(errorText(started.error));
    }
    const total: Summary = { created: 0, updated: 0, invalid: 0, skipped: [] };
    let chunk: ReturnType<typeof toRow>[] = [];
    let size = 0;
    const send = async () => {
      const result = await runLong("importChunk", started.importId, chunk);
      if (!result.ok) throw new Error(result.error);
      total.created += result.created;
      total.updated += result.updated;
      total.invalid += result.invalid;
      total.skipped.push(...result.skipped);
      chunk = [];
      size = 0;
    };
    try {
      for (const [index, cells] of parsed.rows.entries()) {
        const row = toRow(cells, index);
        const rowSize = JSON.stringify(row).length;
        if (chunk.length === MAX_CHUNK_ROWS || size + rowSize > MAX_CHUNK_JSON) {
          await send();
          setProgress({ done: index, total: parsed.rows.length });
        }
        chunk.push(row);
        size += rowSize;
      }
      if (chunk.length) await send();
      await finishImportAction(started.importId);
    } catch (cause) {
      setProgress(null);
      const code = cause instanceof Error ? cause.message : "generic";
      return setError(errorText(code));
    }
    setProgress(null);
    setParsed(null);
    setSummary({ ...total, listId: started.listId });
  }

  if (summary) {
    return (
      <section aria-labelledby="import-summary" className="surface-panel grid max-w-work gap-4 p-5">
        <h2 id="import-summary" className="text-base font-medium">
          {t("contacts.import.summary")}
        </h2>
        <dl className="grid grid-cols-2 gap-5 sm:grid-cols-4">
          {(["created", "updated", "invalid", "skipped"] as const).map((key) => (
            <div key={key} className="grid gap-1">
              <dt className="text-xs text-muted-foreground">{t(`contacts.import.counts.${key}`)}</dt>
              <dd className="text-2xl tabular-nums">{key === "skipped" ? summary.skipped.length : summary[key]}</dd>
            </div>
          ))}
        </dl>
        {summary.skipped.length > 0 && (
          <div className="grid gap-2">
            <h3 className="text-sm font-medium">{t("contacts.import.skippedRows")}</h3>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("contacts.import.row")}</TableHead>
                  <TableHead>{t("contacts.fields.email")}</TableHead>
                  <TableHead>{t("contacts.import.reason")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {summary.skipped.slice(0, SHOWN_SKIPS).map((s) => (
                  <TableRow key={s.line}>
                    <TableCell className="tabular-nums">{s.line}</TableCell>
                    <TableCell>
                      <div className="max-w-58 truncate">{s.email}</div>
                    </TableCell>
                    <TableCell>{t(`contacts.import.reasons.${s.reason}`)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {summary.skipped.length > SHOWN_SKIPS && (
              <p className="text-sm text-text-secondary">{t("contacts.import.moreSkipped", { count: summary.skipped.length - SHOWN_SKIPS })}</p>
            )}
          </div>
        )}
        <div className="flex flex-wrap gap-3">
          <Link href={`/contacts?list=${summary.listId}`} className="text-sm font-medium underline underline-offset-2">
            {t("contacts.import.openList")}
          </Link>
          <Button variant="secondary" size="sm" onClick={() => setSummary(null)}>
            {t("contacts.import.another")}
          </Button>
        </div>
      </section>
    );
  }

  return (
    <section aria-labelledby="import-title" className="surface-panel grid max-w-work gap-5 p-5">
      <div className="grid gap-1">
        <h2 id="import-title" className="text-base font-medium">
          {t("contacts.import.title")}
        </h2>
        <p className="text-sm text-text-secondary">{t("contacts.import.help", { max: MAX_IMPORT_ROWS })}</p>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="import-file">{t("contacts.import.file")}</Label>
        <input
          id="import-file"
          type="file"
          accept=".csv,.txt,text/csv"
          disabled={progress !== null}
          ref={fileRef}
          onChange={(e) => readFile(e.target.files?.[0])}
          className="w-full text-sm file:mr-3 file:h-9 file:rounded-xs file:border-0 file:bg-secondary file:px-3 file:text-sm file:font-medium"
        />
      </div>

      {parsed && (
        <>
          <div className="grid gap-2">
            <h3 className="text-sm font-medium">{t("contacts.import.mapping", { rows: parsed.rows.length })}</h3>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("contacts.import.column")}</TableHead>
                  <TableHead>{t("contacts.import.sample")}</TableHead>
                  <TableHead>{t("contacts.import.field")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {parsed.header.map((h, column) => {
                  // The same key the guess proposes, so "Miasto" lands in `city` like Apollo and Maps data.
                  const guess = guessField(h);
                  const customKey = guess?.kind === "custom" ? guess.key : normaliseKey(h);
                  return (
                    <TableRow key={`${column}-${h}`}>
                      <TableCell className="font-medium">
                        <div className="max-w-42 truncate">{h || t("contacts.import.unnamed", { n: column + 1 })}</div>
                      </TableCell>
                      <TableCell className="text-sm text-text-secondary">
                        <div className="max-w-58 truncate">
                          {parsed.rows
                            .slice(0, 3)
                            .map((r) => r[column])
                            .filter(Boolean)
                            .join(" · ")}
                        </div>
                      </TableCell>
                      <TableCell>
                        <NativeSelect
                          aria-label={t("contacts.import.fieldFor", { column: h || column + 1 })}
                          value={mapping[column]}
                          onChange={(e) => setParsed({ ...parsed, mapping: mapping.map((m, i) => (i === column ? (e.target.value as Mapping) : m)) })}
                        >
                          <option value="skip">{t("contacts.import.skip")}</option>
                          {STANDARD_FIELDS.map((f) => (
                            <option key={f} value={`std:${f}`}>
                              {t(`contacts.fields.${f}`)}
                            </option>
                          ))}
                          {customKey && <option value={`custom:${customKey}`}>{t("contacts.import.customField", { key: customKey })}</option>}
                        </NativeSelect>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>

          <fieldset className="grid gap-3">
            <legend className="mb-1 text-sm font-medium">{t("contacts.import.target")}</legend>
            {lists.length > 0 && (
              <div className="flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-2 text-sm">
                  <Radio name="target" checked={target === "existing"} onChange={() => setTarget("existing")} />
                  {t("contacts.import.existingList")}
                </label>
                <NativeSelect aria-label={t("contacts.import.existingList")} value={listId} disabled={target !== "existing"} onChange={(e) => setListId(e.target.value)}>
                  {lists.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </NativeSelect>
              </div>
            )}
            <label className="flex items-center gap-2 text-sm">
              <Radio name="target" checked={target === "new"} onChange={() => setTarget("new")} />
              {t("contacts.import.newList")}
            </label>
            {target === "new" && (
              <Field id="new-list-name" label={t("contacts.lists.name")} required maxLength={100} value={newListName} onChange={(e) => setNewListName(e.target.value)} />
            )}
          </fieldset>

          {emailColumn === -1 && <p className="text-sm text-destructive">{t("contacts.import.errors.no_email")}</p>}
          {duplicateTarget && <p className="text-sm text-destructive">{t("contacts.import.errors.duplicate_mapping")}</p>}
          {customCount > MAX_CUSTOM_FIELDS && <p className="text-sm text-destructive">{t("contacts.import.errors.too_many_custom", { max: MAX_CUSTOM_FIELDS })}</p>}

          {progress ? (
            <div className="grid gap-1.5">
              <Label htmlFor="import-progress">{t("contacts.import.progress", { done: progress.done, total: progress.total })}</Label>
              <progress id="import-progress" max={progress.total} value={progress.done} className="h-2 w-full accent-foreground" />
              <p className="text-xs text-muted-foreground">{t("contacts.import.keepOpen")}</p>
            </div>
          ) : (
            <Button
              className="justify-self-start"
              disabled={emailColumn === -1 || duplicateTarget || customCount > MAX_CUSTOM_FIELDS || (target === "new" ? !newListName.trim() : !listId)}
              onClick={runImport}
            >
              {t("contacts.import.start", { rows: parsed.rows.length })}
            </Button>
          )}
        </>
      )}
      {error && <FormMessage error={error} />}
    </section>
  );
}
