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
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { DnsCheck } from "@/lib/domain-auth";
import { DnsSummary } from "../domains/dns-summary";
import { bulkMailboxAction } from "./actions";
import { MailboxStatusBadge } from "./status-badge";

type Row = {
  id: string;
  email: string;
  displayName: string;
  createdBy: string;
  status: "ok" | "auth_failed" | "connection_failed";
  paused: boolean;
  usage: string;
  domain: string;
  domainId: string;
  dnsCheck: DnsCheck | null;
  checked: string;
  warmup: "on" | "starting" | "failed" | "off";
};
type BulkAction = "warmup_on" | "warmup_off" | "pause" | "resume";

const WARMUP_STYLE: Record<Row["warmup"], string> = {
  on: "text-success",
  starting: "text-text-secondary",
  failed: "text-warning",
  off: "text-muted-foreground",
};

/** The mailbox list with selection, bulk actions and a one-click warm-up switch per row. */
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
  const all = rows.length > 0 && selected.length === rows.length;

  const act = (ids: string[], action: BulkAction, key: string) => {
    setBusy(key);
    setMessage({});
    startTransition(async () => {
      const result = await bulkMailboxAction({ ids, action });
      setBusy(null);
      if (!result.ok) return setMessage({ error: errorText(result.error) });
      setMessage({ success: t(`bulk.done.${action}`, { count: result.changed }) });
      router.refresh();
    });
  };

  if (rows.length === 0)
    return (
      <div className="glass-dense rounded-lg">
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
    <section aria-label={t("title")} className="glass-dense grid gap-3 rounded-lg p-5 transition-opacity duration-120 group-has-[[data-pending]]/live:opacity-60">
      <div className="flex min-h-9 flex-wrap items-center gap-2">
        <span className="text-sm text-text-secondary tabular-nums" aria-live="polite">
          {selected.length ? t("bulk.selected", { count: selected.length }) : t("bulk.count", { count: rows.length })}
        </span>
        {selected.length > 0 && (
          <div className="flex animate-enter flex-wrap gap-2">
            {(["warmup_on", "warmup_off", "pause", "resume"] as const).map((action) => (
              <Button key={action} size="sm" variant={action === "warmup_on" ? "default" : "secondary"} pending={busy === action} disabled={busy !== null} onClick={() => act(selected, action, action)}>
                {t(`bulk.actions.${action}`)}
              </Button>
            ))}
          </div>
        )}
      </div>
      {(message.error || message.success) && <FormMessage error={message.error} success={message.success} />}
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-8">
              <input
                type="checkbox"
                className="size-4 accent-[var(--brand-ink)]"
                aria-label={t("bulk.selectAll")}
                checked={all}
                ref={(el) => {
                  if (el) el.indeterminate = selected.length > 0 && !all;
                }}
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
                <input
                  type="checkbox"
                  className="size-4 accent-[var(--brand-ink)]"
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
              <TableCell className="max-w-[min(20rem,100cqw_-_2.5rem)]">
                <div className="flex min-w-0 items-center gap-3">
                  <BlobAvatar seed={m.id} label={m.displayName || m.email} />
                  <div className="min-w-0">
                    <Link href={`/mailboxes/${m.id}`} className="block truncate font-medium underline-offset-2 hover:underline">
                      <MorphName name={`mailbox-${m.id}`}>{m.email}</MorphName>
                    </Link>
                    <div className="truncate text-xs text-muted-foreground">
                      {m.displayName} · {t("columns.addedBy")}: {m.createdBy}
                    </div>
                  </div>
                </div>
              </TableCell>
              <TableCell className="hidden @md:table-cell">
                <div className="grid justify-items-start gap-1">
                  <MailboxStatusBadge status={m.status} paused={m.paused} />
                  <span className="text-xs whitespace-nowrap text-text-secondary tabular-nums">
                    {t("columns.checked")}: {m.checked}
                  </span>
                </div>
              </TableCell>
              <TableCell className="hidden @3xl:table-cell">
                <div className="flex items-center gap-2 whitespace-nowrap">
                  <span className={`inline-flex items-center gap-1.5 text-xs font-medium ${WARMUP_STYLE[m.warmup]}`}>
                    <span aria-hidden className={`size-1.5 rounded-full bg-current ${m.warmup === "starting" ? "animate-pulse" : ""}`} />
                    {t(`filters.warmups.${m.warmup}`)}
                  </span>
                  {m.warmup !== "starting" && (
                    <Button
                      size="xs"
                      variant="ghost"
                      pending={busy === m.id}
                      disabled={busy !== null}
                      aria-label={t(m.warmup === "on" ? "bulk.rowOff" : "bulk.rowOn", { email: m.email })}
                      onClick={() => act([m.id], m.warmup === "on" ? "warmup_off" : "warmup_on", m.id)}
                    >
                      {t(m.warmup === "on" ? "bulk.turnOff" : "bulk.turnOn")}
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
