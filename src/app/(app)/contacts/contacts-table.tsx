"use client";

import { ArrowDownIcon, ArrowUpDownIcon, ArrowUpIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useErrorText } from "@/lib/error-text";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type CSSProperties, useState, useTransition } from "react";
import { BlobAvatar } from "@/components/blob-avatar";
import { FormMessage } from "@/components/form-message";
import { MorphName } from "@/components/morph-name";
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
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { type ContactFilter, defaultDir } from "@/lib/contact-filter";
import type { LEAD_STATUSES } from "@/db/schema";
import { bulkContactsAction, createListAction } from "./actions";
import { ContactStatus } from "./status-badge";
import type { Verdict } from "@/lib/verification";

type Row = {
  id: string;
  email: string;
  name: string;
  company: string;
  title: string;
  location: string;
  source: "apollo" | "maps" | "import" | "manual";
  stage: (typeof LEAD_STATUSES)[number] | null;
  lists: string[];
  status: "valid" | "invalid" | "blocked";
  verification: Verdict | null;
  added: string;
};
type Sort = NonNullable<ContactFilter["sort"]>;

// Mirrors MAX_BULK in actions.ts: "all matching" beyond this asks for a narrower filter.
const MAX_BULK = 5000;
const NEW_LIST = "__new__";

export function ContactsTable({
  rows,
  lists,
  currentListId,
  query,
  total,
  sort,
  dir,
}: {
  rows: Row[];
  lists: { id: string; name: string }[];
  currentListId?: string;
  query: string;
  total: number;
  sort: Sort;
  dir?: "asc" | "desc";
}) {
  const t = useTranslations();
  const errorText = useErrorText("contacts");
  const router = useRouter();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [allMatching, setAllMatching] = useState(false);
  const [targetList, setTargetList] = useState(lists[0]?.id ?? NEW_LIST);
  const [newList, setNewList] = useState("");
  const [block, setBlock] = useState(false);
  const [message, setMessage] = useState<{ error?: string; success?: string }>({});
  const [pending, startTransition] = useTransition();
  const allSelected = rows.length > 0 && rows.every((r) => selected.has(r.id));
  const count = allMatching ? total : selected.size;
  const direction = dir ?? defaultDir(sort);

  const toggle = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
    setAllMatching(false);
  };
  const clear = () => {
    setSelected(new Set());
    setAllMatching(false);
  };
  const run = (op: "add_to_list" | "remove_from_list" | "delete", listId?: string) =>
    startTransition(async () => {
      setMessage({});
      let target = listId;
      if (op === "add_to_list" && listId === NEW_LIST) {
        const created = await createListAction(newList);
        if (!created.ok) return setMessage({ error: errorText(created.error) });
        target = created.id;
        setNewList("");
      }
      const selection = allMatching ? { query, expected: total } : { ids: [...selected] };
      const result = await bulkContactsAction({ ...selection, op, listId: target, block });
      if (!result.ok) return setMessage({ error: result.error === "too_many_contacts" ? t("contacts.errors.too_many_contacts", { max: MAX_BULK }) : errorText(result.error) });
      setMessage({ success: t(`contacts.bulk.done.${op}`, { count: result.count }) });
      clear();
      router.refresh();
    });
  const sortHref = (column: Sort) => {
    const next = new URLSearchParams(query);
    next.delete("sort");
    next.delete("dir");
    if (column !== "added") next.set("sort", column);
    // A second click on the sorted column flips it; a new column starts in its natural order.
    const nextDir = column === sort ? (direction === "asc" ? "desc" : "asc") : defaultDir(column);
    if (nextDir !== defaultDir(column)) next.set("dir", nextDir);
    return next.size ? `/contacts?${next}` : "/contacts";
  };
  const header = (column: Sort, label: string, className?: string) => {
    const active = column === sort;
    const Icon = !active ? ArrowUpDownIcon : direction === "asc" ? ArrowUpIcon : ArrowDownIcon;
    return (
      <TableHead aria-sort={active ? (direction === "asc" ? "ascending" : "descending") : undefined} className={className}>
        <Link href={sortHref(column)} scroll={false} className="group/sort -mx-1 inline-flex items-center gap-1 rounded px-1 transition-colors hover:text-foreground">
          {label}
          <Icon
            aria-hidden
            className={`size-3.5 transition-[opacity,transform] duration-120 ${active ? "opacity-100" : "opacity-0 group-hover/sort:opacity-60 group-focus-visible/sort:opacity-60"}`}
          />
        </Link>
      </TableHead>
    );
  };

  return (
    <div className="grid gap-3">
      {allSelected && total > rows.length && (
        <p className="flex animate-enter flex-wrap items-center gap-x-2 gap-y-1 rounded-md bg-brand/10 px-3 py-2 text-sm">
          {allMatching ? (
            <>
              <span>{t("contacts.bulk.allMatchingSelected", { count: total })}</span>
              <button type="button" className="font-medium underline underline-offset-2" onClick={clear}>
                {t("contacts.bulk.clearSelection")}
              </button>
            </>
          ) : total > MAX_BULK ? (
            <span>{t("contacts.bulk.tooManyMatching", { max: MAX_BULK })}</span>
          ) : (
            <>
              <span>{t("contacts.bulk.pageSelected", { count: rows.length })}</span>
              <button type="button" className="font-medium underline underline-offset-2" onClick={() => setAllMatching(true)}>
                {t("contacts.bulk.selectAllMatching", { count: total })}
              </button>
            </>
          )}
        </p>
      )}
      {count > 0 && (
        <div role="group" aria-label={t("contacts.bulk.label")} className="flex animate-enter flex-wrap items-center gap-2 rounded-md border border-border bg-muted/50 p-2">
          <span className="px-1 text-sm font-medium tabular-nums">{t("contacts.bulk.selected", { count })}</span>
          <NativeSelect aria-label={t("contacts.bulk.targetList")} value={targetList} onChange={(e) => setTargetList(e.target.value)}>
            {lists.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
            <option value={NEW_LIST}>{t("contacts.bulk.newList")}</option>
          </NativeSelect>
          {targetList === NEW_LIST && (
            <Input aria-label={t("contacts.bulk.newListName")} placeholder={t("contacts.bulk.newListName")} value={newList} maxLength={100} onChange={(e) => setNewList(e.target.value)} className="h-8 w-48" />
          )}
          <Button size="sm" variant="secondary" pending={pending} disabled={targetList === NEW_LIST && !newList.trim()} onClick={() => run("add_to_list", targetList)}>
            {t("contacts.bulk.addToList")}
          </Button>
          {currentListId && (
            <Button size="sm" variant="secondary" pending={pending} onClick={() => run("remove_from_list", currentListId)}>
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
                <AlertDialogTitle>{t("contacts.bulk.deleteTitle", { count })}</AlertDialogTitle>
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
      {/* A height limit gives the sticky header a scroll box to stick in. */}
      <Table containerClassName="max-h-[max(24rem,calc(100dvh-16rem))]">
        <TableHeader>
          <TableRow>
            <TableHead className="w-8">
              <input
                type="checkbox"
                className="size-4 accent-[var(--brand-ink)]"
                aria-label={t("contacts.bulk.selectPage")}
                checked={allSelected}
                onChange={() => (allSelected ? clear() : setSelected(new Set(rows.map((r) => r.id))))}
              />
            </TableHead>
            {header("name", t("contacts.columns.contact"))}
            {header("company", t("contacts.columns.company"), "hidden @3xl:table-cell")}
            {header("city", t("contacts.columns.location"), "hidden @5xl:table-cell")}
            <TableHead className="hidden @4xl:table-cell">{t("contacts.columns.stage")}</TableHead>
            <TableHead className="hidden @5xl:table-cell">{t("contacts.columns.lists")}</TableHead>
            <TableHead className="hidden @md:table-cell">{t("contacts.columns.status")}</TableHead>
            {header("added", t("contacts.columns.added"), "hidden @2xl:table-cell")}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r, i) => (
            <TableRow
              key={r.id}
              data-state={allMatching || selected.has(r.id) ? "selected" : undefined}
              className="animate-enter"
              // A short cascade on a new view; capped so the last rows are not kept waiting.
              style={{ animationDelay: `${Math.min(i, 12) * 16}ms` } as CSSProperties}
            >
              <TableCell>
                <input
                  type="checkbox"
                  className="size-4 accent-[var(--brand-ink)]"
                  aria-label={t("contacts.bulk.select", { email: r.email })}
                  checked={allMatching || selected.has(r.id)}
                  onChange={() => toggle(r.id)}
                />
              </TableCell>
              <TableCell>
                {/* Width caps sit inside the cell (a <td>'s max-width is undefined in CSS); cqw: on a phone the contact shrinks to what the checkbox leaves of the table. */}
                <div className="flex max-w-[min(14.5rem,100cqw_-_4rem)] min-w-0 items-center gap-3">
                  <BlobAvatar seed={r.id} label={r.name || r.email} />
                  <div className="min-w-0">
                    <Link href={`/contacts/${r.id}`} className="block truncate font-medium underline-offset-2 hover:underline">
                      <MorphName name={`contact-${r.id}`}>{r.name || r.email}</MorphName>
                    </Link>
                    {r.name && <div className="truncate text-xs text-muted-foreground">{r.email}</div>}
                  </div>
                </div>
              </TableCell>
              <TableCell className="hidden @3xl:table-cell">
                <div className="max-w-34">
                  <div className="truncate text-sm">{r.company}</div>
                  {r.title && <div className="truncate text-xs text-muted-foreground">{r.title}</div>}
                </div>
              </TableCell>
              <TableCell className="hidden text-sm text-text-secondary @5xl:table-cell">
                <div className="max-w-22 truncate">{r.location}</div>
              </TableCell>
              <TableCell className="hidden text-sm whitespace-nowrap @4xl:table-cell">{r.stage ? t(`crm.stages.${r.stage}`) : ""}</TableCell>
              <TableCell className="hidden text-sm text-text-secondary @5xl:table-cell">
                <div className="max-w-22 truncate">{r.lists.join(", ")}</div>
              </TableCell>
              <TableCell className="hidden @md:table-cell">
                <ContactStatus status={r.status} verification={r.verification} />
              </TableCell>
              <TableCell className="hidden whitespace-nowrap @2xl:table-cell">
                <div className="text-sm text-text-secondary tabular-nums">{r.added}</div>
                <div className="text-xs text-muted-foreground">{t(`contacts.filters.sources.${r.source}`)}</div>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
