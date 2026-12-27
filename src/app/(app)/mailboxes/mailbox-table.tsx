"use client";

import { useTranslations } from "next-intl";
import { useErrorText } from "@/lib/error-text";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { BlobAvatar } from "@/components/blob-avatar";
import { EmptyState } from "@/components/empty-state";
import { FormMessage } from "@/components/form-message";
import { MorphName } from "@/components/morph-name";
import { Button, buttonVariants } from "@/components/ui/button";
import { ResumeButton } from "@/components/stop-switch";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { DnsCheck } from "@/lib/domain-auth";
import { DnsSummary } from "../domains/dns-summary";
import { bulkMailboxAction, pauseMailboxesAction, resumeMailboxesAction } from "./actions";
import { MailboxStatusBadge } from "./status-badge";

type Row = {
  id: string;
  email: string;
  displayName: string;
  createdBy: string;
  status: "ok" | "auth_failed" | "connection_failed";
  unread: boolean;
  paused: boolean;
  usage: string;
  domain: string;
  domainId: string;
  dnsCheck: DnsCheck | null;
  checked: string;
  warmup: "on" | "starting" | "failed" | "off";
};
type BulkAction = "warmup_on" | "warmup_off" | "pause";

const WARMUP_BADGE = { on: "success", starting: "info", failed: "warning", off: "neutral" } as const;

/** The mailbox list with selection, bulk actions and a warm-up switch per row: off at one click, on after a question. */
export function MailboxTable({ rows }: { rows: Row[] }) {
  const t = useTranslations("mailboxes");
  const errorText = useErrorText("mailboxes.bulk");
  const router = useRouter();
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [message, setMessage] = useState<{ error?: string; success?: string }>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [, startTransition] = useTransition();
  // Rows that left the view (filters) drop out of the selection.
  const selected = rows.filter((r) => picked.has(r.id)).map((r) => r.id);
  // Only what the member sees as paused: one the guard paused a moment ago is not theirs to resume yet.
  const paused = rows.filter((r) => r.paused && picked.has(r.id)).map((r) => r.id);
  const all = rows.length > 0 && selected.length === rows.length;

  // The list again and what happened, after a question was answered with "yes".
  const done = (action: BulkAction | "resume", count: number) => {
    setMessage({ success: t(`bulk.done.${action}`, { count }) });
    router.refresh();
  };
  const act = (ids: string[], action: BulkAction, key: string) => {
    setBusy(key);
    setMessage({});
    startTransition(async () => {
      const result = action === "pause" ? await pauseMailboxesAction(ids) : await bulkMailboxAction({ ids, action });
      setBusy(null);
      if (!result.ok) return setMessage({ error: errorText(result.error) });
      done(action, result.changed);
    });
  };

  if (rows.length === 0)
    return (
      <div>
        <EmptyState
          compact
          title={t("filters.none")}
          action={
            <Link href="/mailboxes" className={buttonVariants({ variant: "secondary", size: "sm" })}>
              {t("filters.clear")}
            </Link>
          }
        />
      </div>
    );

  return (
    <section aria-label={t("title")} className="grid gap-3 transition-opacity duration-150 group-has-[[data-pending]]/live:opacity-60">
      <div className="flex min-h-9 flex-wrap items-center gap-2">
        <span className="text-sm text-text-secondary tabular-nums" aria-live="polite">
          {selected.length ? t("bulk.selected", { count: selected.length }) : t("bulk.count", { count: rows.length })}
        </span>
        {selected.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {(["warmup_on", "warmup_off", "pause"] as const).map((action) => (
              <Button key={action} size="sm" variant={action === "warmup_on" ? "default" : "secondary"} pending={busy === action} disabled={busy !== null} onClick={() => act(selected, action, action)}>
                {t(`bulk.actions.${action}`)}
              </Button>
            ))}
            <ResumeButton
              size="sm"
              variant="secondary"
              label={t("bulk.actions.resume")}
              title={t("bulk.resumeTitle", { count: paused.length })}
              what={{ kind: "mailboxes", ids: paused }}
              disabled={busy !== null || paused.length === 0}
              errorText={errorText}
              onResume={async (seen) => {
                const result = await resumeMailboxesAction(seen);
                if (result.ok) done("resume", seen.length);
                else router.refresh();
                return result;
              }}
            />
          </div>
        )}
      </div>
      {(message.error || message.success) && <FormMessage error={message.error} success={message.success} />}
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-8">
              <Checkbox
                aria-label={t("bulk.selectAll")}
                checked={all}
                indeterminate={selected.length > 0 && !all}
                onChange={(e) => setPicked(new Set(e.target.checked ? rows.map((r) => r.id) : []))}
              />
            </TableHead>
            <TableHead>{t("columns.mailbox")}</TableHead>
            <TableHead className="hidden @md:table-cell">{t("columns.status")}</TableHead>
            <TableHead className="hidden @3xl:table-cell">{t("columns.warmup")}</TableHead>
            <TableHead className="hidden text-right @2xl:table-cell">{t("columns.usage")}</TableHead>
            <TableHead className="hidden @5xl:table-cell">{t("columns.domain")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((m) => (
            <TableRow key={m.id} data-state={picked.has(m.id) ? "selected" : undefined}>
              <TableCell>
                <Checkbox
                  aria-label={t("bulk.select", { email: m.email })}
                  checked={picked.has(m.id)}
                  onChange={(e) =>
                    setPicked((current) => {
                      const next = new Set(current);
                      if (e.target.checked) next.add(m.id);
                      else next.delete(m.id);
                      return next;
                    })
                  }
                />
              </TableCell>
              <TableCell>
                <div className="flex max-w-[min(18.5rem,100cqw_-_4rem)] min-w-0 items-center gap-3">
                  <BlobAvatar seed={m.id} label={m.displayName || m.email} />
                  <div className="min-w-0">
                    <Link href={`/mailboxes/${m.id}`} className="block truncate font-medium underline-offset-2 hover:underline">
                      <MorphName name={`mailbox-${m.id}`}>{m.email}</MorphName>
                    </Link>
                    <div className="truncate text-xs text-muted-foreground">
                      {m.displayName}, {t("columns.addedBy")}: {m.createdBy}
                    </div>
                  </div>
                </div>
              </TableCell>
              <TableCell className="hidden @md:table-cell">
                <div className="grid justify-items-start gap-1">
                  <MailboxStatusBadge status={m.status} paused={m.paused} unread={m.unread} />
                  <span className="text-xs whitespace-nowrap text-text-secondary tabular-nums">
                    {t("columns.checked")}: {m.checked}
                  </span>
                </div>
              </TableCell>
              <TableCell className="hidden @3xl:table-cell">
                <div className="flex items-center gap-2 whitespace-nowrap">
                  <Badge variant={WARMUP_BADGE[m.warmup]}>{t(`filters.warmups.${m.warmup}`)}</Badge>
                  {(m.warmup === "off" || m.warmup === "failed") && (
                    <ResumeButton
                      size="xs"
                      variant="ghost"
                      label={t("bulk.turnOn")}
                      ariaLabel={t("bulk.rowOn", { email: m.email })}
                      title={t("bulk.rowOnTitle", { email: m.email })}
                      body={t("bulk.rowOnBody")}
                      disabled={busy !== null}
                      errorText={errorText}
                      onResume={async () => {
                        const result = await bulkMailboxAction({ ids: [m.id], action: "warmup_on" });
                        if (result.ok) done("warmup_on", result.changed);
                        return result;
                      }}
                    />
                  )}
                  {m.warmup === "on" && (
                    <Button
                      size="xs"
                      variant="ghost"
                      pending={busy === m.id}
                      disabled={busy !== null}
                      aria-label={t("bulk.rowOff", { email: m.email })}
                      onClick={() => act([m.id], "warmup_off", m.id)}
                    >
                      {t("bulk.turnOff")}
                    </Button>
                  )}
                </div>
              </TableCell>
              <TableCell className="hidden text-right tabular-nums @2xl:table-cell">{m.usage}</TableCell>
              <TableCell className="hidden @5xl:table-cell">
                <Link href={`/domains/${m.domainId}`} className="grid gap-1 underline-offset-2 hover:underline">
                  <span className="text-sm">{m.domain}</span>
                  <DnsSummary check={m.dnsCheck} />
                </Link>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </section>
  );
}
