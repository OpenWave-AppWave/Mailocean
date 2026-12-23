"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import Papa from "papaparse";
import { useState } from "react";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { SegmentedControl } from "@/components/segmented-control";
import { Textarea } from "@/components/textarea";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { decodeCsv, guessField, MAX_CHUNK_ROWS, MAX_IMPORT_ROWS } from "@/lib/contact-import";
import { useErrorText } from "@/lib/error-text";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import type { AddInput } from "../actions";

type Person = AddInput["people"][number];
type Sum = { added: number; already: number; stopped: number; invalid: number };
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const cell = (value: string | undefined) => (value ?? "").trim().slice(0, 300);

/** The people of a CSV file: columns by their headers, or just addresses when there are none. */
function peopleOf(text: string): Person[] | null {
  const rows = Papa.parse<string[]>(text, { skipEmptyLines: "greedy" }).data;
  const header = (rows[0] ?? []).map((h) => guessField(h));
  const at = (field: string) => header.findIndex((h) => h?.kind === "standard" && h.field === field);
  const [email, first, last] = [at("email"), at("firstName"), at("lastName")];
  if (email !== -1) return rows.slice(1).map((row) => ({ email: cell(row[email]), firstName: cell(row[first]), lastName: cell(row[last]) }));
  const column = (rows[0] ?? []).findIndex((value) => value.includes("@"));
  return column === -1 ? null : rows.map((row) => ({ email: cell(row[column]), firstName: "", lastName: "" }));
}

/** One person or a file. Either way with when and to what they agreed: that is what has to be shown when somebody asks. */
export function AddPeople({ listId, today }: { listId: string; today: string }) {
  const t = useTranslations("marketing.subscribers.add");
  const errorText = useErrorText("marketing");
  const router = useRouter();
  const toast = useToast();
  const [mode, setMode] = useState<"member" | "import">("member");
  const [one, setOne] = useState({ email: "", firstName: "" });
  const [file, setFile] = useState<{ name: string; people: Person[] } | null>(null);
  const [consentOn, setConsentOn] = useState("");
  const [consentText, setConsentText] = useState("");
  const [stated, setStated] = useState(false);
  const [error, setError] = useState<string>();
  const [sum, setSum] = useState<Sum | null>(null);
  const [pending, start] = useLongTask();

  async function pick(chosen: File | undefined) {
    setError(undefined);
    setSum(null);
    setFile(null);
    if (!chosen) return;
    if (chosen.size > MAX_FILE_BYTES) return setError(t("fileTooLarge"));
    const people = peopleOf(decodeCsv(new Uint8Array(await chosen.arrayBuffer())));
    if (!people?.length) return setError(t("fileWithoutEmails"));
    if (people.length > MAX_IMPORT_ROWS) return setError(t("fileTooLarge"));
    setFile({ name: chosen.name, people });
  }

  function submit() {
    start(async () => {
      setError(undefined);
      setSum(null);
      const people = mode === "member" ? [{ ...one, lastName: "" }] : (file?.people ?? []);
      if (!people.length) return setError(t("noFile"));
      const total: Sum = { added: 0, already: 0, stopped: 0, invalid: 0 };
      for (let i = 0; i < people.length; i += MAX_CHUNK_ROWS) {
        const result = await runLong("addSubscribers", listId, { people: people.slice(i, i + MAX_CHUNK_ROWS), source: mode, consentOn, consentText, stated: stated as true });
        // What was added before stays; sending the file again adds nobody twice.
        if (!result.ok) {
          setSum(i ? total : null);
          router.refresh();
          return setError(errorText(result.error));
        }
        for (const key of ["added", "already", "stopped", "invalid"] as const) total[key] += result[key];
      }
      setSum(total);
      if (total.added) toast({ title: t("done", { count: total.added }) });
      setOne({ email: "", firstName: "" });
      setStated(false);
      router.refresh();
    });
  }

  return (
    <section aria-labelledby="add-title" className="surface-panel grid gap-4 p-5">
      <div className="grid gap-1">
        <h2 id="add-title" className="text-base font-medium">
          {t("title")}
        </h2>
        <p className="max-w-prose text-sm text-text-secondary">{t("help")}</p>
      </div>
      <SegmentedControl label={t("how")} value={mode} onValueChange={(value) => setMode(value as "member" | "import")} items={(["member", "import"] as const).map((value) => ({ value, label: t(value) }))} />
      <form
        method="post"
        className="grid max-w-prose gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        {mode === "member" ? (
          <div className="grid items-start gap-4 @md/main:grid-cols-2">
            <Field id="add-email" type="email" label={t("email")} required maxLength={254} value={one.email} onChange={(e) => setOne({ ...one, email: e.target.value })} autoComplete="off" />
            <Field id="add-first" label={t("firstName")} maxLength={100} value={one.firstName} onChange={(e) => setOne({ ...one, firstName: e.target.value })} autoComplete="off" />
          </div>
        ) : (
          <div className="grid gap-1.5">
            <Field id="add-file" type="file" accept=".csv,.txt,text/csv,text/plain" label={t("file")} help={t("fileHelp")} required onChange={(e) => void pick(e.target.files?.[0])} />
            {file && <p className="text-sm tabular-nums">{t("inFile", { count: file.people.length })}</p>}
          </div>
        )}
        <div className="max-w-60">
          <Field id="add-day" type="date" label={t("consentOn")} help={mode === "import" ? t("consentOnMany") : undefined} required min="2000-01-01" max={today} value={consentOn} onChange={(e) => setConsentOn(e.target.value)} />
        </div>
        <Textarea id="add-consent" label={t("consentText")} help={t("consentHelp")} rows={3} required maxLength={1000} value={consentText} onChange={(e) => setConsentText(e.target.value)} />
        <label className="flex min-h-8 items-start gap-2 text-sm">
          <Checkbox checked={stated} required onChange={(e) => setStated(e.target.checked)} />
          <span>{t("stated")}</span>
        </label>
        <div>
          <Button type="submit" pending={pending}>
            {t("submit")}
          </Button>
        </div>
        <FormMessage error={error} />
        {sum && (
          <p role="status" className="text-sm">
            {t("sum", sum)}
          </p>
        )}
      </form>
    </section>
  );
}
