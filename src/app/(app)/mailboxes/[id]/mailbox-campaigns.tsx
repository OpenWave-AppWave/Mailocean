"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { useState, useTransition } from "react";
import { FormMessage } from "@/components/form-message";
import { OwnPasswordField } from "@/components/own-password-field";
import { NativeSelect } from "@/components/native-select";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { SteadyList } from "@/components/steady-list";
import { useErrorText } from "@/lib/error-text";
import { setMailboxCampaignAction } from "../actions";

type Campaign = { id: string; name: string; status: "draft" | "active" | "paused"; assigned: boolean; begun: number; /** Adding a mailbox takes the own password. */ sends: boolean };

/** The campaigns this mailbox sends for, with adding it to another one and taking it out. */
export function MailboxCampaigns({ mailboxId, campaigns }: { mailboxId: string; campaigns: Campaign[] }) {
  const t = useTranslations("mailboxes.campaigns");
  const tc = useTranslations("campaigns.status");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const assigned = campaigns.filter((c) => c.assigned);
  const others = campaigns.filter((c) => !c.assigned);
  const [chosen, setChosen] = useState("");
  const [own, setOwn] = useState("");
  const errorText = useErrorText("mailboxes");
  // Chosen each time: after one was added, a second press must not add the next one.
  const pick = others.some((c) => c.id === chosen) ? chosen : "";
  const asks = others.some((c) => c.id === pick && c.sends);
  const change = (campaignId: string, on: boolean) =>
    startTransition(async () => {
      setError(null);
      const result = await setMailboxCampaignAction(mailboxId, campaignId, on, on && asks ? own : "");
      setOwn("");
      if (!result.ok) setError(result.error === "not_found" ? t("failed") : errorText(result.error));
    });

  return (
    <div className="grid gap-4">
      {assigned.length === 0 ? (
        <p className="text-sm text-text-secondary">{t("none")}</p>
      ) : (
        <SteadyList>
          <ul className="grid gap-1.5">
            {assigned.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5 text-sm shadow-[inset_0_-1px_0_var(--border)]">
                <span className="flex min-w-0 items-center gap-2">
                  <Link href={`/campaigns/${c.id}`} className="truncate font-medium underline-offset-2 hover:underline">
                    {c.name}
                  </Link>
                  <span className="text-xs text-muted-foreground">{tc(c.status)}</span>
                </span>
                <Button type="button" size="sm" variant="ghost" className="text-destructive" disabled={pending} onClick={() => change(c.id, false)} aria-label={t("removeFrom", { name: c.name })} aria-describedby={c.begun > 0 ? `begun-${c.id}` : undefined}>
                  {t("remove")}
                </Button>
                {c.begun > 0 && (
                  <p id={`begun-${c.id}`} className="w-full text-xs text-text-secondary">
                    {t("takenOver", { count: c.begun })}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </SteadyList>
      )}
      {others.length > 0 && (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (pick) change(pick, true);
          }}
        >
          <div className="grid min-w-56 flex-1 gap-1.5">
            <Label htmlFor="mailbox-campaign">{t("addLabel")}</Label>
            <NativeSelect id="mailbox-campaign" value={pick} onChange={(e) => setChosen(e.target.value)} required>
                <option value="">{t("choose")}</option>
              {others.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({tc(c.status)})
                </option>
              ))}
            </NativeSelect>
          </div>
          {asks && (
            <div className="min-w-56 flex-1">
              <OwnPasswordField id="mailbox-campaign-own-password" value={own} onChange={setOwn} />
            </div>
          )}
          <Button type="submit" variant="secondary" pending={pending}>
            {t("add")}
          </Button>
        </form>
      )}
      {error && <FormMessage error={error} />}
    </div>
  );
}
