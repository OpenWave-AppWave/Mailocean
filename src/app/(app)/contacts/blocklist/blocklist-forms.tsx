"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { type ChangeEvent, type FormEvent, useState, useTransition } from "react";
import { FormMessage } from "@/components/form-message";
import { SteadyList } from "@/components/steady-list";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { decodeCsv } from "@/lib/contact-import";
import { addSuppressionsAction, removeSuppressionAction } from "../actions";

const BATCH = 1000;

export function BlocklistForm() {
  const t = useTranslations("contacts.blocklist");
  const router = useRouter();
  const [text, setText] = useState("");
  const [message, setMessage] = useState<{ error?: string; success?: string }>({});
  const [pending, startTransition] = useTransition();

  async function loadFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    // First cell of every line: works for a plain list and for a CSV export with the address first.
    const lines = decodeCsv(new Uint8Array(await file.arrayBuffer()))
      .split(/\r?\n/)
      .map((line) => line.split(/[;,\t]/)[0].trim().replace(/^"|"$/g, ""))
      .filter(Boolean);
    setText([text.trim(), ...lines].filter(Boolean).join("\n"));
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const lines = text.split(/\r?\n/).filter((l) => l.trim());
    startTransition(async () => {
      setMessage({});
      let added = 0;
      let existing = 0;
      const invalid: string[] = [];
      for (let i = 0; i < lines.length; i += BATCH) {
        const result = await addSuppressionsAction(lines.slice(i, i + BATCH));
        if (!result.ok) return setMessage({ error: t("error") });
        added += result.added;
        existing += result.existing;
        invalid.push(...result.invalid);
      }
      setMessage({
        success: t("result", { added, existing }),
        error: invalid.length ? t("invalidLines", { count: invalid.length, lines: invalid.slice(0, 5).join(", ") }) : undefined,
      });
      setText(invalid.join("\n"));
      router.refresh();
    });
  }

  return (
    <form onSubmit={submit} className="grid gap-3">
      <div className="grid gap-1.5">
        <Label htmlFor="blocklist-lines">{t("lines")}</Label>
        <textarea
          id="blocklist-lines"
          rows={6}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={"jan@firma.pl\nkonkurencja.pl"}
          className="rounded-xs border border-input bg-field px-3 py-2 font-mono text-sm"
        />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="blocklist-file">{t("file")}</Label>
        <input
          id="blocklist-file"
          type="file"
          accept=".csv,.txt,text/csv,text/plain"
          onChange={loadFile}
          className="w-full text-sm file:mr-3 file:h-9 file:rounded-xs file:border-0 file:bg-secondary file:px-3 file:text-sm file:font-medium"
        />
      </div>
      <Button type="submit" className="justify-self-start" disabled={pending || !text.trim()}>
        {t("add")}
      </Button>
      {message.success && <FormMessage success={message.success} />}
      {message.error && <FormMessage error={message.error} />}
    </form>
  );
}

type Entry = { id: string; kind: "email" | "domain"; value: string; createdBy: string; created: string };

export function BlocklistTable({ entries }: { entries: Entry[] }) {
  const t = useTranslations("contacts.blocklist");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <SteadyList>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t("value")}</TableHead>
            <TableHead className="hidden @lg:table-cell">{t("kind")}</TableHead>
            <TableHead className="hidden @2xl:table-cell">{t("addedBy")}</TableHead>
            <TableHead>
              <span className="sr-only">{t("remove")}</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {entries.map((e) => (
            <TableRow key={e.id}>
              <TableCell className="font-mono text-sm">
                <div className="max-w-[min(16.5rem,100cqw_-_7.5rem)] truncate">{e.value}</div>
              </TableCell>
              <TableCell className="hidden text-sm @lg:table-cell">{t(`kinds.${e.kind}`)}</TableCell>
              <TableCell className="hidden text-sm text-text-secondary @2xl:table-cell">
                <div>{e.createdBy || t("system")}</div>
                <div className="text-xs text-muted-foreground tabular-nums">{e.created}</div>
              </TableCell>
              <TableCell className="text-right">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={pending}
                  aria-label={t("removeEntry", { value: e.value })}
                  onClick={() =>
                    startTransition(async () => {
                      await removeSuppressionAction(e.id);
                      router.refresh();
                    })
                  }
                >
                  {t("remove")}
                </Button>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </SteadyList>
  );
}
