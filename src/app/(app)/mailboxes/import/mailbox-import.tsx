"use client";

import { CheckIcon, LoaderCircleIcon, XIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import Papa from "papaparse";
import { useEffect, useState } from "react";
import { Field } from "@/components/field";
import { Gauge } from "@/components/gauge";
import { FormMessage } from "@/components/form-message";
import { Textarea } from "@/components/textarea";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { decodeCsv } from "@/lib/contact-import";
import { MAX_MAILBOX_ROWS, type MailboxRow, readMailboxRows } from "@/lib/mailbox-import";
import { useRouter } from "next/navigation";
import { runLong } from "@/lib/run-long";
import type { importMailboxAction } from "../actions";
import { errorText } from "../error-text";
import { signInInPopup } from "../microsoft-connect";

// "confirm": servers named only in the domain's DNS wait in the row until the member has seen them and connects again.
// "microsoft": a Microsoft 365 row waiting for its own sign-in at Microsoft (`error`: how the last try ended).
type Outcome = { state: "working" } | { state: "done" } | { state: "failed"; error: string } | { state: "confirm" } | { state: "microsoft"; error?: string };
type ImportResult = Awaited<ReturnType<typeof importMailboxAction>>;
type Parsed = ReturnType<typeof readMailboxRows>;

const MAX_FILE_BYTES = 1024 * 1024;
// Two logins tested at a time: members saw requests fail at once with more in flight (feature 025 hotfix).
const PARALLEL = 2;
// A request that failed on the way (not an answer about the mailbox) is sent again after a pause.
const TRANSPORT_RETRIES = 2;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function MailboxImport() {
  const t = useTranslations();
  const router = useRouter();
  const [text, setText] = useState("");
  const [parsed, setParsed] = useState<Parsed | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dailyLimit, setDailyLimit] = useState("30");
  const [minInterval, setMinInterval] = useState("5");
  const [warmup, setWarmup] = useState(false);
  const [outcomes, setOutcomes] = useState<Record<number, Outcome>>({});
  const [running, setRunning] = useState(false);

  // Passwords live only in this tab: leaving mid-import would drop the rest silently.
  useEffect(() => {
    if (!running) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [running]);

  const read = (csv: string) => {
    setError(null);
    setOutcomes({});
    const { data } = Papa.parse<string[]>(csv.trim(), { skipEmptyLines: "greedy" });
    const result = readMailboxRows(data);
    if (result.missingColumns.length) {
      setParsed(null);
      return setError(t("mailboxes.import.missingColumns", { columns: result.missingColumns.join(", ") }));
    }
    if (result.rows.length === 0) {
      setParsed(null);
      return setError(t("mailboxes.import.empty"));
    }
    setParsed(result);
  };

  const ready = (parsed?.rows ?? []).filter((r) => !r.issue && outcomes[r.line]?.state !== "done" && outcomes[r.line]?.state !== "microsoft");
  const waitingForMicrosoft = Object.values(outcomes).filter((o) => o.state === "microsoft").length;
  const toConfirm = Object.values(outcomes).filter((o) => o.state === "confirm").length;
  const done = Object.values(outcomes).filter((o) => o.state === "done").length;
  const failed = Object.values(outcomes).filter((o) => o.state === "failed").length;
  const valid = (parsed?.rows ?? []).filter((r) => !r.issue).length;
  const settle = (line: number, outcome: Outcome) => setOutcomes((current) => ({ ...current, [line]: outcome }));

  const start = async () => {
    const options = { dailyLimit: Number(dailyLimit), minIntervalMinutes: Number(minInterval), warmup };
    if (!Number.isInteger(options.dailyLimit) || options.dailyLimit < 1 || options.dailyLimit > 2000 || !Number.isInteger(options.minIntervalMinutes) || options.minIntervalMinutes < 1 || options.minIntervalMinutes > 120) {
      return setError(t("mailboxes.import.invalidOptions"));
    }
    setError(null);
    setRunning(true);
    const queue = [...ready];
    const work = async () => {
      for (let row = queue.shift(); row; row = queue.shift()) {
        settle(row.line, { state: "working" });
        const payload = { email: row.email, password: row.password, username: row.username, displayName: row.displayName, smtpHost: row.smtpHost, smtpPort: row.smtpPort, imapHost: row.imapHost, imapPort: row.imapPort, dailyLimit: row.dailyLimit };
        const send = () => runLong("importMailbox", payload, options).catch((): ImportResult => ({ ok: false, error: "generic" }));
        let result = await send();
        // The server's budget for bulk tests ran out: wait and try the same row again.
        for (let retries = 0; !result.ok && (result.error === "rate_limited" || (result.error === "generic" && retries < TRANSPORT_RETRIES)); ) {
          const transport = result.error === "generic";
          if (transport) retries++;
          await sleep(transport ? 3_000 : 15_000);
          result = await send();
          // The lost request may have connected the mailbox after all.
          if (transport && !result.ok && result.error === "already_connected") result = { ok: true, id: "" };
        }
        if (!result.ok && result.error === "confirm_servers" && result.servers) {
          const { smtp, imap } = result.servers;
          const domain = domainOf(row);
          const same = (r: MailboxRow) => !r.issue && !r.smtpHost && domainOf(r) === domain;
          // One domain has one answer: its other rows need not ask again.
          const lines = [row.line, ...queue.filter(same).map((r) => r.line)];
          queue.splice(0, queue.length, ...queue.filter((r) => !same(r)));
          setParsed((current) => current && { ...current, rows: current.rows.map((r) => (lines.includes(r.line) ? { ...r, smtpHost: smtp.host, smtpPort: smtp.port, imapHost: imap.host, imapPort: imap.port } : r)) });
          for (const line of lines) settle(line, { state: "confirm" });
          continue;
        }
        settle(row.line, result.ok ? { state: "done" } : result.error === "microsoft_signin" ? { state: "microsoft" } : { state: "failed", error: result.error });
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, work));
    setRunning(false);
    router.refresh();
  };

  return (
    <div className="grid gap-5">
      <section aria-labelledby="import-source" className="surface-panel grid gap-3 p-5">
        <h2 id="import-source" className="text-base font-medium">
          {t("mailboxes.import.sourceTitle")}
        </h2>
        <p className="text-sm text-text-secondary">{t("mailboxes.import.help", { max: MAX_MAILBOX_ROWS })}</p>
        <pre className="overflow-x-auto bg-muted px-3 py-2 font-mono text-xs contain-inline-size">email,password,name,smtp_host,smtp_port,imap_host,imap_port,daily_limit</pre>
        <p className="text-xs text-muted-foreground">{t("mailboxes.import.columnsHelp")}</p>
        <div className="grid gap-1.5">
          <Label htmlFor="mailbox-file">{t("mailboxes.import.file")}</Label>
          <input
            id="mailbox-file"
            type="file"
            accept=".csv,.txt,text/csv"
            disabled={running}
            onChange={async (e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              if (file.size > MAX_FILE_BYTES) return setError(t("mailboxes.import.fileTooLarge"));
              read(decodeCsv(new Uint8Array(await file.arrayBuffer())));
            }}
            className="w-full text-sm file:mr-3 file:h-9 file:rounded-xs file:border-0 file:bg-secondary file:px-3 file:text-sm file:font-medium file:text-foreground"
          />
        </div>
        <Textarea id="mailbox-paste" label={t("mailboxes.import.paste")} rows={5} spellCheck={false} autoComplete="off" value={text} disabled={running} onChange={(e) => setText(e.target.value)} className="font-mono text-xs" />
        <div>
          <Button type="button" variant="secondary" disabled={running || !text.trim()} onClick={() => read(text)}>
            {t("mailboxes.import.check")}
          </Button>
        </div>
        <FormMessage error={error ?? undefined} />
      </section>

      {parsed && (
        <section aria-labelledby="import-preview" className="grid gap-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 id="import-preview" className="text-base font-medium">
              {t("mailboxes.import.previewTitle", { count: parsed.rows.length })}
            </h2>
            {parsed.tooMany && <p className="text-sm text-warning">{t("mailboxes.import.tooMany", { max: MAX_MAILBOX_ROWS })}</p>}
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <Field id="import-limit" label={t("mailboxes.import.dailyLimit")} type="number" min={1} max={2000} value={dailyLimit} onChange={(e) => setDailyLimit(e.target.value)} disabled={running} className="w-28" />
            <Field id="import-interval" label={t("mailboxes.import.interval")} type="number" min={1} max={120} value={minInterval} onChange={(e) => setMinInterval(e.target.value)} disabled={running} className="w-28" />
            <label className="flex h-9 items-center gap-2 text-sm">
              <Checkbox checked={warmup} disabled={running} onChange={(e) => setWarmup(e.target.checked)} />
              {t("mailboxes.import.warmup")}
            </label>
          </div>
          <p className="text-xs text-muted-foreground">{t("mailboxes.import.optionsHelp")}</p>

          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-12">{t("mailboxes.import.columns.line")}</TableHead>
                <TableHead>{t("mailboxes.import.columns.mailbox")}</TableHead>
                <TableHead>{t("mailboxes.import.columns.servers")}</TableHead>
                <TableHead>{t("mailboxes.import.columns.limit")}</TableHead>
                <TableHead>{t("mailboxes.import.columns.result")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {parsed.rows.map((row) => (
                <TableRow key={row.line}>
                  <TableCell className="text-text-secondary tabular-nums">{row.line}</TableCell>
                  <TableCell>
                    <div className="max-w-58">
                      <div className="truncate font-medium">{row.email || "—"}</div>
                      {row.displayName && <div className="truncate text-xs text-muted-foreground">{row.displayName}</div>}
                    </div>
                  </TableCell>
                  <TableCell className="text-sm text-text-secondary">
                    <div className="max-w-50 truncate">{servers(row) ?? t("mailboxes.import.autoServers")}</div>
                  </TableCell>
                  <TableCell className="text-sm text-text-secondary tabular-nums">{row.dailyLimit ?? dailyLimit}</TableCell>
                  <TableCell className="text-sm">
                    <RowStatus
                      t={t}
                      row={row}
                      outcome={outcomes[row.line]}
                      onMicrosoft={async () => {
                        settle(row.line, { state: "working" });
                        const status = await signInInPopup({ email: row.email, displayName: row.displayName, dailyLimit: row.dailyLimit ?? Number(dailyLimit), minIntervalMinutes: Number(minInterval) });
                        settle(row.line, status === "ok" ? { state: "done" } : { state: "microsoft", error: status });
                      }}
                    />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>

          {Object.keys(outcomes).length > 0 && (
            <div className="grid gap-1.5" role="status" aria-live="polite">
              <Gauge value={done + failed} of={Math.max(valid, 1)} />
              <p className="text-sm text-text-secondary tabular-nums">{t("mailboxes.import.progress", { done, failed })}</p>
              {toConfirm > 0 && !running && <p className="text-sm text-warning">{t("mailboxes.import.confirmQueue", { count: toConfirm })}</p>}
              {waitingForMicrosoft > 0 && <p className="text-sm text-text-secondary">{t("mailboxes.import.microsoftQueue", { count: waitingForMicrosoft })}</p>}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" pending={running} disabled={ready.length === 0} onClick={start}>
              {failed > 0 && !running ? t("mailboxes.import.retry", { count: ready.length }) : t("mailboxes.import.start", { count: ready.length })}
            </Button>
            {done > 0 && !running && (
              <Link href="/mailboxes" className={buttonVariants({ variant: "secondary" })}>
                {t("mailboxes.import.toMailboxes")}
              </Link>
            )}
          </div>
        </section>
      )}
    </div>
  );

}

function RowStatus({ t, row, outcome, onMicrosoft }: { t: ReturnType<typeof useTranslations>; row: MailboxRow; outcome?: Outcome; onMicrosoft: () => void }) {
  if (row.issue) return <span className="text-destructive">{t(`mailboxes.import.issues.${row.issue}`)}</span>;
  if (!outcome) return <span className="text-text-secondary">{t("mailboxes.import.waiting")}</span>;
  if (outcome.state === "working")
    return (
      <span className="inline-flex items-center gap-1.5 text-text-secondary">
        <LoaderCircleIcon aria-hidden className="size-3.5 animate-spin" />
        {t("mailboxes.import.working")}
      </span>
    );
  if (outcome.state === "confirm")
    return (
      <span className="grid gap-0.5">
        <span className="text-warning">{t("mailboxes.import.confirmServers")}</span>
        <span className="text-xs break-all">{servers(row)}</span>
      </span>
    );
  if (outcome.state === "microsoft")
    return (
      <span className="grid justify-items-start gap-1">
        <Button type="button" size="sm" variant="secondary" onClick={onMicrosoft}>
          {t("mailboxes.import.microsoftSignIn")}
        </Button>
        {outcome.error && <span className="text-xs text-destructive">{errorText(t, outcome.error)}</span>}
      </span>
    );
  if (outcome.state === "failed")
    return (
      <span className="inline-flex items-start gap-1.5 text-destructive">
        <XIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
        {errorText(t, outcome.error)}
      </span>
    );
  return (
    <span className="inline-flex items-start gap-1.5 text-success">
      <CheckIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
      <span>
        {t("mailboxes.import.connected")}
      </span>
    </span>
  );
}

const domainOf = (row: MailboxRow) => row.email.split("@")[1];

function servers(row: MailboxRow) {
  if (!row.smtpHost && !row.imapHost) return null;
  return [row.smtpHost && `SMTP ${row.smtpHost}:${row.smtpPort ?? 465}`, row.imapHost && `IMAP ${row.imapHost}:${row.imapPort ?? 993}`].filter(Boolean).join(", ");
}
