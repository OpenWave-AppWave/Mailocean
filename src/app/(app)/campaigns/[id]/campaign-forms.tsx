"use client";

import { useTranslations } from "next-intl";
import { useErrorText } from "@/lib/error-text";
import { useRouter } from "next/navigation";
import { type FormEvent, useState, useTransition } from "react";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { NativeSelect } from "@/components/native-select";
import { OwnPasswordField } from "@/components/own-password-field";
import { Textarea } from "@/components/textarea";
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
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  deleteCampaignAction,
  duplicateCampaignAction,
  launchCampaignAction,
  pauseCampaignAction,
  resumeCampaignAction,
  saveAudienceAction,
  saveScheduleAction,
  type ScheduleFormInput,
  updateCampaignSettingsAction,
} from "../actions";
import { SectionError, useSavedForm, useUnsaved } from "@/components/save-bar";
import { StopSwitch } from "@/components/stop-switch";

export function SettingsForm({
  campaignId,
  products,
  initial,
  defaultUnsubscribeText,
}: {
  campaignId: string;
  products: { id: string; name: string }[];
  initial: { name: string; productId: string; audience: string; unsubscribeText: string };
  defaultUnsubscribeText: string;
}) {
  const t = useTranslations("campaigns.settings");
  const { value: values, setValue: setValues, error, submit } = useSavedForm({
    id: "settings",
    label: t("title"),
    initial,
    save: (value) => updateCampaignSettingsAction(campaignId, value),
  });
  return (
    <form className="grid gap-4" onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        submit();
      }}>
      <div className="grid items-start gap-4 sm:grid-cols-2">
        <Field id="settings-name" label={t("name")} required maxLength={120} value={values.name} onChange={(e) => setValues({ ...values, name: e.target.value })} />
        <div className="grid gap-1.5">
          <Label htmlFor="settings-product">{t("product")}</Label>
          <NativeSelect id="settings-product" value={values.productId} onChange={(e) => setValues({ ...values, productId: e.target.value })}>
            <option value="">{t("noProduct")}</option>
            {products.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </NativeSelect>
        </div>
      </div>
      <Textarea
        id="settings-audience"
        label={t("audience")}
        help={t("audienceHelp")}
        rows={3}
        maxLength={2000}
        value={values.audience}
        onChange={(e) => setValues({ ...values, audience: e.target.value })}
      />
      <Textarea
        id="settings-unsubscribe"
        label={t("unsubscribeText")}
        help={t("unsubscribeHelp")}
        rows={2}
        maxLength={300}
        placeholder={defaultUnsubscribeText}
        value={values.unsubscribeText}
        onChange={(e) => setValues({ ...values, unsubscribeText: e.target.value })}
      />
      <SectionError code={error} />
    </form>
  );
}

// Ticking a box off and on again is no change.
const sortedIds = (v: { listIds: string[]; mailboxIds: string[] }) => ({ listIds: v.listIds.toSorted(), mailboxIds: v.mailboxIds.toSorted() });
const sortedDays = (v: ScheduleFormInput) => ({ ...v, sendDays: v.sendDays.toSorted() });

type Options = {
  lists: { id: string; name: string; size: number }[];
  mailboxes: { id: string; email: string; displayName: string; paused: boolean; status: string; dailyLimit: number }[];
};

/** `begun`: by mailbox, the conversations it has started and not finished. `sends`: adding a mailbox takes the own password. */
export function AudienceForm({ campaignId, options, begun, sends, initial, size, leftOut }: { campaignId: string; options: Options; begun: Record<string, number>; sends: boolean; initial: { listIds: string[]; mailboxIds: string[] }; size: number; leftOut: number }) {
  const t = useTranslations("campaigns.audience");
  const [own, setOwn] = useState("");
  const save = async (value: typeof initial) => {
    const result = await saveAudienceAction(campaignId, value, asks ? own : "");
    setOwn("");
    return result;
  };
  const { value: values, setValue: setValues, error, submit } = useSavedForm({ id: "audience", label: t("title"), initial, save, project: sortedIds });
  const asks = sends && values.mailboxIds.some((id) => !initial.mailboxIds.includes(id));
  const toggle = (key: "listIds" | "mailboxIds", id: string, on: boolean) =>
    setValues({ ...values, [key]: on ? [...values[key], id] : values[key].filter((x) => x !== id) });
  const left = Object.entries(begun).reduce((sum, [id, n]) => sum + (values.mailboxIds.includes(id) ? 0 : n), 0);
  return (
    <form className="grid gap-5" onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        submit();
      }}>
      <fieldset id="lists" className="grid gap-2">
        <legend className="mb-1 text-sm font-medium">{t("lists")}</legend>
        {options.lists.length === 0 && <p className="text-sm text-muted-foreground">{t("noLists")}</p>}
        {options.lists.map((l) => (
          <label key={l.id} className="flex items-center gap-2 text-sm">
            <Checkbox className="size-4" checked={values.listIds.includes(l.id)} onChange={(e) => toggle("listIds", l.id, e.target.checked)} />
            {l.name} <span className="text-text-secondary tabular-nums">({t("listSize", { count: l.size })})</span>
          </label>
        ))}
        <p className="text-sm font-medium tabular-nums">{t("total", { count: size })}</p>
        {leftOut > 0 && <p className="max-w-prose text-sm text-text-secondary">{t("leftOut", { count: leftOut })}</p>}
      </fieldset>
      <MailboxPicker mailboxes={options.mailboxes} selected={values.mailboxIds} onChange={(mailboxIds) => setValues({ ...values, mailboxIds })} />
      <p role="status" className="text-sm empty:hidden">
        {left > 0 && values.mailboxIds.length > 0 && t("takenOver", { count: left })}
      </p>
      {asks && (
        <div className="grid max-w-md gap-1.5">
          <OwnPasswordField id="audience-own-password" value={own} onChange={setOwn} />
          <p className="text-xs text-muted-foreground">{t("ownPasswordWhy")}</p>
        </div>
      )}
      <SectionError code={error} />
    </form>
  );
}

type PickerMailbox = Options["mailboxes"][number];
const usable = (m: PickerMailbox) => !m.paused && m.status === "ok";

/** Sending mailboxes grouped by domain, with search, a whole-domain checkbox and select all / none for what is shown. */
function MailboxPicker({ mailboxes, selected, onChange }: { mailboxes: PickerMailbox[]; selected: string[]; onChange: (ids: string[]) => void }) {
  const t = useTranslations("campaigns.audience");
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const shown = q ? mailboxes.filter((m) => m.email.toLowerCase().includes(q) || m.displayName.toLowerCase().includes(q)) : mailboxes;
  const chosen = new Set(selected);
  const groups = Map.groupBy(shown, (m) => m.email.split("@")[1] ?? "");
  const perDay = mailboxes.filter((m) => chosen.has(m.id) && usable(m)).reduce((sum, m) => sum + m.dailyLimit, 0);
  const setMany = (ids: string[], on: boolean) => {
    const next = new Set(selected);
    for (const id of ids) {
      if (on) next.add(id);
      else next.delete(id);
    }
    onChange([...next]);
  };

  return (
    <fieldset id="mailboxes" className="grid gap-3">
      <legend className="mb-1 text-sm font-medium">{t("mailboxes")}</legend>
      <p className="text-xs text-muted-foreground">{t("mailboxesHelp")}</p>
      {mailboxes.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("noMailboxes")}</p>
      ) : (
        <>
          <div className="flex flex-wrap items-end gap-2">
            <div className="grid min-w-56 flex-1 gap-1.5">
              <Label htmlFor="mailbox-search">{t("search")}</Label>
              <Input id="mailbox-search" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("searchPlaceholder")} autoComplete="off" />
            </div>
            <Button type="button" size="sm" variant="secondary" disabled={shown.length === 0} onClick={() => setMany(shown.map((m) => m.id), true)}>
              {q ? t("selectShown") : t("selectAll")}
            </Button>
            <Button type="button" size="sm" variant="ghost" disabled={!shown.some((m) => chosen.has(m.id))} onClick={() => setMany(shown.map((m) => m.id), false)}>
              {q ? t("clearShown") : t("clearAll")}
            </Button>
          </div>
          <p className="text-sm font-medium tabular-nums" aria-live="polite">
            {t("selected", { count: selected.length, perDay })}
          </p>
          <div className="grid max-h-96 gap-3 overflow-y-auto pr-1">
            {shown.length === 0 && <p className="text-sm text-muted-foreground">{t("noMatch")}</p>}
            {[...groups].map(([domain, boxes]) => {
              const on = boxes.filter((b) => chosen.has(b.id)).length;
              return (
                <div key={domain} role="group" aria-label={domain} className="grid gap-1.5">
                  <label className="flex items-start gap-2 text-sm font-medium">
                    <Checkbox
                      className="mt-0.5 size-4 shrink-0"
                      ref={(el) => {
                        if (el) el.indeterminate = on > 0 && on < boxes.length;
                      }}
                      checked={on === boxes.length}
                      onChange={(e) => setMany(
                        boxes.map((b) => b.id),
                        e.target.checked,
                      )}
                    />
                    <span className="min-w-0 [overflow-wrap:anywhere]">
                      {t("wholeDomain", { domain })}{" "}
                      <span className="font-normal text-text-secondary tabular-nums">
                        {on}/{boxes.length}
                      </span>
                    </span>
                  </label>
                  <div className="grid gap-1.5 pl-6">
                    {boxes.map((m) => {
                      const state = m.paused ? "paused" : m.status === "ok" ? null : "broken";
                      return (
                        <label key={m.id} className="flex items-start gap-2 text-sm">
                          <Checkbox className="mt-0.5 size-4 shrink-0" checked={chosen.has(m.id)} onChange={(e) => setMany([m.id], e.target.checked)} />
                          <span className="min-w-0 [overflow-wrap:anywhere]">
                            {m.email} <span className="ml-1.5 text-text-secondary">{t("perDay", { count: m.dailyLimit })}</span>
                            {state && <span className="ml-1.5 text-destructive">{t(state)}</span>}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
    </fieldset>
  );
}

const DAYS = [1, 2, 3, 4, 5, 6, 0];
const toTime = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
const toMinutes = (time: string) => {
  const [h, m] = time.split(":").map(Number);
  return h * 60 + (m || 0);
};

export function ScheduleForm({ campaignId, timeZones, initial }: { campaignId: string; timeZones: string[]; initial: ScheduleFormInput }) {
  const t = useTranslations("campaigns.schedule");
  const { value: values, setValue: setValues, error, submit } = useSavedForm({ id: "schedule", label: t("title"), initial, save: (value) => saveScheduleAction(campaignId, value), project: sortedDays });
  return (
    <form className="grid gap-5" onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        submit();
      }}>
      <fieldset className="grid gap-2">
        <legend className="mb-1 text-sm font-medium">{t("days")}</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-2">
          {DAYS.map((day) => (
            <label key={day} className="flex items-center gap-2 text-sm">
              <Checkbox
                className="size-4"
                checked={values.sendDays.includes(day)}
                onChange={(e) => setValues({ ...values, sendDays: e.target.checked ? [...values.sendDays, day] : values.sendDays.filter((d) => d !== day) })}
              />
              {t(`day.${day}`)}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="grid items-start gap-4 sm:grid-cols-3">
        <Field id="window-start" type="time" label={t("from")} required value={toTime(values.windowStart)} onChange={(e) => setValues({ ...values, windowStart: toMinutes(e.target.value) })} />
        <Field id="window-end" type="time" label={t("to")} required value={toTime(values.windowEnd === 1440 ? 1439 : values.windowEnd)} onChange={(e) => setValues({ ...values, windowEnd: toMinutes(e.target.value) })} />
        <div className="grid gap-1.5">
          <Label htmlFor="time-zone">{t("timeZone")}</Label>
          <NativeSelect id="time-zone" value={values.timeZone} onChange={(e) => setValues({ ...values, timeZone: e.target.value })}>
            {timeZones.map((tz) => (
              <option key={tz} value={tz}>
                {tz}
              </option>
            ))}
          </NativeSelect>
        </div>
      </div>
      <Field
        id="daily-new"
        type="number"
        inputMode="numeric"
        min={1}
        max={1000}
        label={t("dailyNew")}
        help={t("dailyNewHelp")}
        required
        value={String(values.dailyNewLimit)}
        onChange={(e) => setValues({ ...values, dailyNewLimit: Number(e.target.value) })}
        className="max-w-32"
      />
      <label className="flex items-start gap-2 text-sm">
        <Checkbox className="mt-0.5 size-4" checked={values.businessDays} onChange={(e) => setValues({ ...values, businessDays: e.target.checked })} />
        {t("businessDays")}
      </label>
      <label className="flex items-start gap-2 text-sm">
        <Checkbox className="mt-0.5 size-4" checked={values.stopOnCompanyReply} onChange={(e) => setValues({ ...values, stopOnCompanyReply: e.target.checked })} />
        {t("stopOnCompanyReply")}
      </label>
      <p className="text-xs text-muted-foreground">{t("stopOnReply")}</p>
      <SectionError code={error} />
    </form>
  );
}

export function DeleteCampaign({ campaignId, name }: { campaignId: string; name: string }) {
  const t = useTranslations();
  const errorText = useErrorText("campaigns");
  const router = useRouter();
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  return (
    <div className="grid gap-2">
    <FormMessage error={error} />
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant="ghost" className="justify-self-start text-destructive" disabled={pending}>
          {t("campaigns.delete")}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("campaigns.deleteTitle", { name })}</AlertDialogTitle>
          <AlertDialogDescription>{t("campaigns.deleteBody")}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            onClick={() =>
              startTransition(async () => {
                const result = await deleteCampaignAction(campaignId);
                if (!result.ok) return setError(errorText(result.error));
                router.push("/campaigns");
              })
            }
          >
            {t("campaigns.delete")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    </div>
  );
}

/** A command, not an edit: copies the saved campaign as a new draft (without lists) and opens it. */
export function DuplicateCampaign({ campaignId }: { campaignId: string }) {
  const t = useTranslations("campaigns");
  const errorText = useErrorText("campaigns");
  const router = useRouter();
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          variant="secondary"
          pending={pending}
          onClick={() =>
            startTransition(async () => {
              const result = await duplicateCampaignAction(campaignId);
              if (!result.ok) return setError(errorText(result.error));
              router.push(`/campaigns/${result.id}`);
            })
          }
        >
          {t("duplicate.button")}
        </Button>
        {error && <FormMessage error={error} />}
      </div>
      <p className="text-xs text-muted-foreground">{t("duplicate.help")}</p>
    </div>
  );
}

/**
 * Launch a draft, or pause and resume. Launching or resuming with unsaved changes would send the saved version, so it waits
 * for the save bar; after a launch the campaign opens on its overview.
 */
export function LaunchControls({ campaignId, name, status, ready, compact = false }: { campaignId: string; name: string; status: "draft" | "active" | "paused"; ready: boolean; compact?: boolean }) {
  const t = useTranslations();
  const errorText = useErrorText("campaigns");
  const router = useRouter();
  const unsaved = useUnsaved();
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  const hint = status === "active" ? null : unsaved ? t("campaigns.saveBar.launchBlocked") : ready ? null : t("campaigns.launch.notReady");
  const look = { size: compact ? "sm" : "default", disabled: !ready || unsaved, title: compact ? (hint ?? undefined) : undefined } as const;
  return (
    <div className="flex flex-wrap items-center gap-3">
      {status === "draft" ? (
        <Button
          {...look}
          pending={pending}
          onClick={() =>
            startTransition(async () => {
              setError(undefined);
              const result = await launchCampaignAction(campaignId);
              if (!result.ok) return setError(errorText(result.error));
              router.push(`/campaigns/${campaignId}`);
              router.refresh();
            })
          }
        >
          {t("campaigns.launch.launch")}
        </Button>
      ) : (
        <StopSwitch
          end
          size={look.size}
          stopped={status === "paused"}
          stopLabel={t("campaigns.launch.pause")}
          onStop={async () => {
            setError(undefined);
            const result = await pauseCampaignAction(campaignId);
            if (!result.ok) return setError(errorText(result.error));
            router.refresh();
          }}
          label={t("campaigns.launch.resume")}
          title={t("campaigns.launch.resumeTitle", { name })}
          what={{ kind: "campaign", id: campaignId }}
          disabled={look.disabled}
          hint={look.title}
          errorText={errorText}
          onResume={async ([seen]) => {
            const result = await resumeCampaignAction(campaignId, seen.at);
            router.refresh();
            return result;
          }}
        />
      )}
      {!compact && hint && <span className="text-sm text-text-secondary">{hint}</span>}
      {error && <FormMessage error={error} />}
    </div>
  );
}
