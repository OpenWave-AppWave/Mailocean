"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useActionState, useState, useTransition } from "react";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useErrorText } from "@/lib/error-text";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { deleteMediaAction, uploadMediaAction } from "./actions";

export function UploadForm() {
  const t = useTranslations("campaigns.media");
  const errors = useErrorText("campaigns");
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

/** Asks the AI to describe an image again (or for the first time, e.g. after the OpenAI key was added). */
export function DescribeMedia({ id, name, described }: { id: string; name: string; described: boolean }) {
  const t = useTranslations("campaigns.media");
  const errors = useErrorText("campaigns");
  const router = useRouter();
  const [pending, start] = useLongTask();
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="grid gap-1">
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className="justify-self-start"
        pending={pending}
        aria-label={t(described ? "describeAgainLabel" : "describeLabel", { name })}
        onClick={() =>
          start(async () => {
            const result = await runLong("describeMedia", id);
            setError(result.ok ? null : errors(result.error));
            if (result.ok) router.refresh();
          })
        }
      >
        {pending ? t("describing") : t(described ? "describeAgain" : "describe")}
      </Button>
      {error && <FormMessage error={error} />}
    </div>
  );
}

export function DeleteMedia({ id, name, used }: { id: string; name: string; used: boolean }) {
  const t = useTranslations("campaigns.media");
  const errors = useErrorText("campaigns");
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
