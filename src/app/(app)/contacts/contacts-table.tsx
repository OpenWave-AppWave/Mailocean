"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { FormMessage } from "@/components/form-message";
import { NativeSelect } from "@/components/native-select";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { bulkContactsAction } from "./actions";
import { ContactStatus } from "./status-badge";

type Row = { id: string; email: string; name: string; company: string; lists: string[]; status: "valid" | "invalid" | "blocked"; added: string };

export function ContactsTable({ rows, lists, currentListId }: { rows: Row[]; lists: { id: string; name: string }[]; currentListId?: string }) {
  const t = useTranslations();
  const router = useRouter();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [targetList, setTargetList] = useState(lists[0]?.id ?? "");
  const [block, setBlock] = useState(false);
  const [message, setMessage] = useState<{ error?: string; success?: string }>({});
  const [pending, startTransition] = useTransition();
  const allSelected = rows.length > 0 && rows.every((r) => selected.has(r.id));

  const toggle = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  };
  const run = (op: "add_to_list" | "remove_from_list" | "delete", listId?: string) =>
    startTransition(async () => {
      setMessage({});
      const result = await bulkContactsAction({ ids: [...selected], op, listId, block });
      if (!result.ok) return setMessage({ error: t(`contacts.errors.${result.error}`) });
      setMessage({ success: t(`contacts.bulk.done.${op}`, { count: result.count }) });
      setSelected(new Set());
      router.refresh();
    });

  return (
    <div className="grid gap-3">
      {selected.size > 0 && (
        <div role="group" aria-label={t("contacts.bulk.label")} className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-muted/50 p-2">
          <span className="px-1 text-sm font-medium tabular-nums">{t("contacts.bulk.selected", { count: selected.size })}</span>
          {lists.length > 0 && (
            <>
              <NativeSelect aria-label={t("contacts.bulk.targetList")} value={targetList} onChange={(e) => setTargetList(e.target.value)}>
                {lists.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </NativeSelect>
              <Button size="sm" variant="secondary" disabled={pending} onClick={() => run("add_to_list", targetList)}>
                {t("contacts.bulk.addToList")}
              </Button>
            </>
          )}
          {currentListId && (
            <Button size="sm" variant="secondary" disabled={pending} onClick={() => run("remove_from_list", currentListId)}>
              {t("contacts.bulk.removeFromList")}
            </Button>
          )}
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button size="sm" variant="ghost" className="text-destructive" disabled={pending}>
                {t("contacts.bulk.delete")}
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>{t("contacts.bulk.deleteTitle", { count: selected.size })}</AlertDialogTitle>
                <AlertDialogDescription>{t("contacts.deleteBody")}</AlertDialogDescription>
              </AlertDialogHeader>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" className="size-4 accent-[var(--brand-ink)]" checked={block} onChange={(e) => setBlock(e.target.checked)} />
                {t("contacts.alsoBlock")}
              </label>
              <AlertDialogFooter>
                <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
                <AlertDialogAction variant="destructive" onClick={() => run("delete")}>
                  {t("contacts.bulk.delete")}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
      )}
      <FormMessage error={message.error} success={message.success} />
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-8">
              <input
                type="checkbox"
                className="size-4 accent-[var(--brand-ink)]"
                aria-label={t("contacts.bulk.selectPage")}
                checked={allSelected}
                onChange={() => setSelected(allSelected ? new Set() : new Set(rows.map((r) => r.id)))}
              />
            </TableHead>
            <TableHead>{t("contacts.columns.contact")}</TableHead>
            <TableHead>{t("contacts.columns.company")}</TableHead>
            <TableHead>{t("contacts.columns.lists")}</TableHead>
            <TableHead>{t("contacts.columns.status")}</TableHead>
            <TableHead>{t("contacts.columns.added")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => (
            <TableRow key={r.id} data-state={selected.has(r.id) ? "selected" : undefined}>
              <TableCell>
                <input
                  type="checkbox"
                  className="size-4 accent-[var(--brand-ink)]"
                  aria-label={t("contacts.bulk.select", { email: r.email })}
                  checked={selected.has(r.id)}
                  onChange={() => toggle(r.id)}
                />
              </TableCell>
              <TableCell className="max-w-72">
                <Link href={`/contacts/${r.id}`} className="block truncate font-medium underline-offset-2 hover:underline">
                  {r.email}
                </Link>
                {r.name && <div className="truncate text-xs text-muted-foreground">{r.name}</div>}
              </TableCell>
              <TableCell className="max-w-48 truncate text-sm">{r.company}</TableCell>
              <TableCell className="max-w-48 truncate text-sm text-text-secondary">{r.lists.join(", ")}</TableCell>
              <TableCell>
                <ContactStatus status={r.status} />
              </TableCell>
              <TableCell className="text-sm text-text-secondary tabular-nums">{r.added}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
