"use client";

import { Checkbox } from "@/components/ui/checkbox";
import { runLong } from "@/lib/run-long";
import { useFormatter, useTranslations } from "next-intl";
import { useErrorText } from "@/lib/error-text";
import Link from "next/link";
import { useRouter } from "next/navigation";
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
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/native-select";
import { type ContactInput, deleteContactAction } from "./actions";

const FIELDS = ["firstName", "lastName", "company", "title", "website", "phone"] as const;
type Values = Omit<ContactInput, "custom"> & { custom: { key: string; value: string }[] };

// The time zone is kept as the custom field "timezone" (feature 025), edited through its own select.
const ZONE_KEY = "timezone";

export function ContactForm({ contactId, initial, lists, timeZones }: { contactId: string | null; initial: Values; lists: { id: string; name: string }[]; timeZones?: string[] }) {
  const t = useTranslations();
  const errorText = useErrorText("contacts");
  const format = useFormatter();
  const router = useRouter();
  const [values, setValues] = useState(initial);
  const [message, setMessage] = useState<{ error?: string; success?: string; existingId?: string; blockedBy?: string; erased?: boolean }>({});
  const [pending, setPending] = useState(false);

  /** `returning`: the member has read that this person was erased before. */
  async function save(returning: boolean) {
    setPending(true);
    setMessage({});
    const result = await runLong("saveContact", contactId, values, returning);
    setPending(false);
    if (!result.ok && "block" in result) {
      const { kind, value, by, origin, reason, at } = result.block;
      const date = format.dateTime(new Date(at), { dateStyle: "medium" });
      return setMessage({ error: t(`contacts.blockedBy.${reason}`, { kind, value, name: by ?? (origin ? t(`origin.${origin.kind}`, { name: origin.name }) : ""), date }), blockedBy: value });
    }
    if (!result.ok) {
      return setMessage({ error: errorText(result.error), existingId: "existingId" in result ? String(result.existingId) : undefined, erased: result.error === "erased_before" });
    }
    if (contactId === null && "id" in result) return router.push(`/contacts/${result.id}`);
    setMessage({ success: t("contacts.saved") });
    router.refresh();
  }

  const setCustom = (index: number, patch: Partial<{ key: string; value: string }>) =>
    setValues({ ...values, custom: values.custom.map((c, i) => (i === index ? { ...c, ...patch } : c)) });
  const zone = values.custom.find((c) => c.key === ZONE_KEY)?.value ?? "";
  const setZone = (value: string) => {
    const others = values.custom.filter((c) => c.key !== ZONE_KEY);
    setValues({ ...values, custom: value ? [...others, { key: ZONE_KEY, value }] : others });
  };

  return (
    <form
      onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        void save(false);
      }}
      className="grid gap-5"
    >
      <Field id="contact-email" type="email" label={t("contacts.fields.email")} required maxLength={254} value={values.email} onChange={(e) => setValues({ ...values, email: e.target.value })} />
      <div className="grid items-start gap-4 sm:grid-cols-2">
        {FIELDS.map((name) => (
          <Field
            key={name}
            id={`contact-${name}`}
            label={t(`contacts.fields.${name}`)}
            maxLength={500}
            value={values[name] ?? ""}
            onChange={(e) => setValues({ ...values, [name]: e.target.value })}
          />
        ))}
      </div>

      {timeZones && (
        <div className="grid gap-1.5 sm:max-w-sm">
          <Label htmlFor="contact-time-zone">{t("contacts.timeZone.label")}</Label>
          <NativeSelect id="contact-time-zone" value={zone} onChange={(e) => setZone(e.target.value)}>
            <option value="">{t("contacts.timeZone.automatic")}</option>
            {/* A zone typed into a file but missing from this list stays selectable. */}
            {(zone && !timeZones.includes(zone) ? [zone, ...timeZones] : timeZones).map((tz) => (
              <option key={tz} value={tz}>
                {tz}
              </option>
            ))}
          </NativeSelect>
          <p className="text-xs text-muted-foreground">{t("contacts.timeZone.help")}</p>
        </div>
      )}

      <fieldset className="grid gap-2">
        <legend className="mb-1 text-sm font-medium">{t("contacts.customFields")}</legend>
        <p className="text-xs text-muted-foreground">{t("contacts.customFieldsHelp")}</p>
        {values.custom.map((c, index) =>
          timeZones && c.key === ZONE_KEY ? null : (
          <div key={index} className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)_auto] items-center gap-2">
            <Input aria-label={t("contacts.customKey", { n: index + 1 })} maxLength={40} value={c.key} onChange={(e) => setCustom(index, { key: e.target.value })} />
            <Input aria-label={t("contacts.customValue", { n: index + 1 })} maxLength={500} value={c.value} onChange={(e) => setCustom(index, { value: e.target.value })} />
            <Button type="button" variant="ghost" size="sm" onClick={() => setValues({ ...values, custom: values.custom.filter((_, i) => i !== index) })}>
              {t("contacts.removeField")}
            </Button>
          </div>
          ),
        )}
        {values.custom.length < 30 && (
          <Button type="button" variant="secondary" size="sm" className="justify-self-start" onClick={() => setValues({ ...values, custom: [...values.custom, { key: "", value: "" }] })}>
            {t("contacts.addField")}
          </Button>
        )}
      </fieldset>

      {lists.length > 0 && (
        <fieldset className="grid gap-2">
          <legend className="mb-1 text-sm font-medium">{t("contacts.columns.lists")}</legend>
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            {lists.map((l) => (
              <label key={l.id} className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={values.listIds.includes(l.id)}
                  onChange={(e) =>
                    setValues({ ...values, listIds: e.target.checked ? [...values.listIds, l.id] : values.listIds.filter((x) => x !== l.id) })
                  }
                />
                {l.name}
              </label>
            ))}
          </div>
        </fieldset>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <Button pending={pending} type="submit">
          {pending ? t("common.saving") : t("common.save")}
        </Button>
        <FormMessage error={message.error} success={message.success} />
        {message.erased && (
          <Button type="button" variant="secondary" pending={pending} onClick={() => void save(true)}>
            {t("contacts.addAnyway")}
          </Button>
        )}
        {message.existingId && (
          <Link href={`/contacts/${message.existingId}`} className="text-sm underline underline-offset-2">
            {t("contacts.openExisting")}
          </Link>
        )}
        {message.blockedBy && (
          <Link href={`/contacts/blocklist?q=${encodeURIComponent(message.blockedBy)}`} className="text-sm underline underline-offset-2">
            {t("contacts.openBlocklist")}
          </Link>
        )}
      </div>
    </form>
  );
}

export function DeleteContact({ contactId, email }: { contactId: string; email: string }) {
  const t = useTranslations();
  const errorText = useErrorText("contacts");
  const router = useRouter();
  const [block, setBlock] = useState(false);
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  return (
    <div className="grid gap-2">
      <AlertDialog>
        <AlertDialogTrigger asChild>
          <Button variant="ghost" className="justify-self-start text-destructive" disabled={pending}>
            {t("contacts.delete")}
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("contacts.deleteTitle", { email })}</AlertDialogTitle>
            <AlertDialogDescription>{t("contacts.deleteBody")}</AlertDialogDescription>
          </AlertDialogHeader>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={block} onChange={(e) => setBlock(e.target.checked)} />
            {t("contacts.alsoBlock")}
          </label>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() =>
                startTransition(async () => {
                  const result = await deleteContactAction(contactId, block);
                  if (!result.ok) return setError(errorText(result.error));
                  router.push("/contacts");
                })
              }
            >
              {t("contacts.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {error && <FormMessage error={error} />}
    </div>
  );
}
