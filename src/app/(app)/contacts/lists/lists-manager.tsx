"use client";

import { useTranslations } from "next-intl";
import { useErrorText } from "@/lib/error-text";
import Link from "next/link";
import { type FormEvent, useState, useTransition } from "react";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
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
import { createListAction, deleteListAction, renameListAction } from "../actions";

type List = { id: string; name: string; size: number; createdBy: string; created: string };

export function ListsManager({ lists }: { lists: List[] }) {
  const t = useTranslations();
  const errorText = useErrorText("contacts");
  const [name, setName] = useState("");
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const [message, setMessage] = useState<{ error?: string; success?: string }>({});
  const [pending, startTransition] = useTransition();
  const run = (action: () => Promise<{ ok: boolean; error?: string }>, after?: () => void) =>
    startTransition(async () => {
      setMessage({});
      const result = await action();
      if (!result.ok) return setMessage({ error: errorText(result.error ?? "generic") });
      after?.();
    });

  return (
    <div className="grid max-w-work gap-10">
      <div className="grid gap-3">
      <form
        className="surface-panel flex flex-col gap-3 p-5 sm:flex-row sm:items-end"
        onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault();
          run(() => createListAction(name), () => setName(""));
        }}
      >
        <div className="flex-1">
          <Field id="list-name" label={t("contacts.lists.newName")} required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <Button type="submit" disabled={pending}>
          {t("contacts.lists.create")}
        </Button>
      </form>
      <FormMessage error={message.error} success={message.success} />
      </div>
      <section aria-labelledby="lists-title" className="grid gap-3">
        <h2 id="lists-title" className="text-base font-medium">
          {t("contacts.tabs.lists")}
        </h2>
        {lists.length === 0 ? (
          <p className="text-sm text-text-secondary">{t("contacts.lists.empty")}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("contacts.lists.name")}</TableHead>
                <TableHead className="hidden text-right @md:table-cell">{t("contacts.lists.size")}</TableHead>
                <TableHead className="hidden @xl:table-cell">{t("contacts.lists.createdBy")}</TableHead>
                <TableHead>
                  <span className="sr-only">{t("contacts.lists.actions")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {lists.map((l) => (
                <TableRow key={l.id}>
                  <TableCell>
                    {editing?.id === l.id ? (
                      <form
                        className="flex items-center gap-2"
                        onSubmit={(event: FormEvent<HTMLFormElement>) => {
                          event.preventDefault();
                          run(() => renameListAction(l.id, editing.name), () => setEditing(null));
                        }}
                      >
                        <Input aria-label={t("contacts.lists.rename", { name: l.name })} maxLength={100} required value={editing.name} onChange={(e) => setEditing({ id: l.id, name: e.target.value })} />
                        <Button type="submit" size="sm" disabled={pending}>
                          {t("common.save")}
                        </Button>
                        <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(null)}>
                          {t("common.cancel")}
                        </Button>
                      </form>
                    ) : (
                      <Link href={`/contacts?list=${l.id}`} className="block max-w-[min(16.5rem,100cqw_-_10.5rem)] truncate font-medium underline-offset-2 hover:underline">
                        {l.name}
                      </Link>
                    )}
                  </TableCell>
                  <TableCell className="hidden text-right tabular-nums @md:table-cell">{l.size}</TableCell>
                  <TableCell className="hidden text-sm text-text-secondary @xl:table-cell">
                    <div>{l.createdBy}</div>
                    <div className="text-xs text-muted-foreground tabular-nums">{l.created}</div>
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex flex-wrap justify-end gap-1">
                      <Button size="sm" variant="ghost" onClick={() => setEditing({ id: l.id, name: l.name })} aria-label={t("contacts.lists.rename", { name: l.name })}>
                        {t("contacts.lists.renameShort")}
                      </Button>
                      <AlertDialog>
                        <AlertDialogTrigger asChild>
                          <Button size="sm" variant="ghost" className="text-destructive" aria-label={t("contacts.lists.deleteLabel", { name: l.name })}>
                            {t("contacts.lists.deleteShort")}
                          </Button>
                        </AlertDialogTrigger>
                        <AlertDialogContent>
                          <AlertDialogHeader>
                            <AlertDialogTitle>{t("contacts.lists.delete", { name: l.name })}</AlertDialogTitle>
                            <AlertDialogDescription>{t("contacts.lists.deleteBody")}</AlertDialogDescription>
                          </AlertDialogHeader>
                          <AlertDialogFooter>
                            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
                            <AlertDialogAction variant="destructive" onClick={() => run(() => deleteListAction(l.id))}>
                              {t("contacts.lists.deleteShort")}
                            </AlertDialogAction>
                          </AlertDialogFooter>
                        </AlertDialogContent>
                      </AlertDialog>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>
    </div>
  );
}
