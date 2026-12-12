import { useTranslations } from "next-intl";
import { useState } from "react";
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
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";

export type Summary = { added: number; existing: number; noEmail: number; blocked: number; failed: number; credits?: number };

/** List picker and the button that saves the selection, behind a confirmation that names the cost. */
export function AddToList({
  id,
  lists,
  selected,
  pending,
  confirmTitle,
  confirmBody,
  onAdd,
}: {
  id: string;
  lists: { id: string; name: string }[];
  selected: number;
  pending: boolean;
  confirmTitle: string;
  confirmBody: string;
  onAdd: (listId: string) => void;
}) {
  const t = useTranslations("prospects");
  const tc = useTranslations("common");
  const [listId, setListId] = useState(lists[0]?.id ?? "");
  const [open, setOpen] = useState(false);
  if (lists.length === 0) return <p className="text-sm text-text-secondary">{t("noLists")}</p>;
  return (
    <div className="flex flex-wrap items-end gap-3">
      <div className="grid gap-1.5">
        <Label htmlFor={`${id}-list`}>{t("list")}</Label>
        <NativeSelect id={`${id}-list`} value={listId} onChange={(e) => setListId(e.target.value)}>
          {lists.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </NativeSelect>
      </div>
      <Button type="button" pending={pending} disabled={selected === 0} onClick={() => setOpen(true)}>
        {t("add", { count: selected })}
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirmTitle}</AlertDialogTitle>
            <AlertDialogDescription>{confirmBody}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{tc("cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setOpen(false);
                onAdd(listId);
              }}
            >
              {t("confirmAdd")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

export function SummaryText({ summary }: { summary: Summary }) {
  const t = useTranslations("prospects");
  return (
    <p role="status" className="text-sm text-success">
      {t("summary", { added: summary.added, existing: summary.existing, noEmail: summary.noEmail, blocked: summary.blocked + summary.failed })}
      {summary.credits !== undefined && ` ${t("credits", { count: summary.credits })}`}
    </p>
  );
}
