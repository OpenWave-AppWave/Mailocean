"use client";

import { useTranslations } from "next-intl";
import { useActionState, useState, useTransition } from "react";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { deleteMediaAction, uploadMediaAction } from "./actions";

export function UploadForm() {
  const t = useTranslations("campaigns.media");
  const errors = useTranslations("campaigns.errors");
  const [state, action, pending] = useActionState(uploadMediaAction, null);
  const [isImage, setIsImage] = useState(true);
  return (
    <form action={action} className="grid gap-4 sm:max-w-lg">
      <div className="grid gap-1.5">
        <Label htmlFor="media-file">{t("file")}</Label>
        <Input
          id="media-file"
          name="file"
          type="file"
          required
          accept="image/png,image/jpeg,image/gif,application/pdf"
          aria-describedby="media-file-help"
          onChange={(e) => setIsImage(!e.target.files?.[0]?.type.includes("pdf"))}
        />
        <p id="media-file-help" className="text-xs text-muted-foreground">
          {t("fileHelp")}
        </p>
      </div>
      {isImage && <Field id="media-alt" name="alt" required maxLength={200} label={t("alt")} help={t("altHelp")} />}
      <div className="flex flex-wrap items-center gap-3">
        <Button pending={pending} type="submit">
          {pending ? t("uploading") : t("upload")}
        </Button>
        <FormMessage error={state && !state.ok ? errors(state.error) : null} success={state?.ok ? t("uploaded") : null} />
      </div>
    </form>
  );
}

export function DeleteMedia({ id, name, used }: { id: string; name: string; used: boolean }) {
  const t = useTranslations("campaigns.media");
  const errors = useTranslations("campaigns.errors");
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="grid gap-1">
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className="justify-self-start text-destructive"
        pending={pending}
        disabled={used}
        aria-label={t("deleteLabel", { name })}
        onClick={() =>
          start(async () => {
            const result = await deleteMediaAction(id);
            setError(result.ok ? null : errors(result.error));
          })
        }
      >
        {t("delete")}
      </Button>
      {error && <FormMessage error={error} />}
    </div>
  );
}
