"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { useState, useTransition } from "react";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { Button } from "@/components/ui/button";
import { startMicrosoftSignInAction } from "./actions";
import { errorText } from "./error-text";

/** The Microsoft logo's four squares, drawn so it needs no image file. */
function MicrosoftMark() {
  return (
    <svg aria-hidden viewBox="0 0 21 21" className="size-4 shrink-0">
      <rect x="1" y="1" width="9" height="9" fill="#f25022" />
      <rect x="11" y="1" width="9" height="9" fill="#7fba00" />
      <rect x="1" y="11" width="9" height="9" fill="#00a4ef" />
      <rect x="11" y="11" width="9" height="9" fill="#ffb900" />
    </svg>
  );
}

/** Adding a Microsoft 365 / Outlook.com mailbox: settings first, then the member signs in at Microsoft. */
export function MicrosoftConnect({ email, cap, configured, initialError, onBack }: { email: string; cap: number; configured: boolean; initialError?: string; onBack: () => void }) {
  const t = useTranslations();
  const [displayName, setDisplayName] = useState("");
  const [dailyLimit, setDailyLimit] = useState("30");
  const [minInterval, setMinInterval] = useState("5");
  const [error, setError] = useState<string | undefined>(initialError && errorText(t, initialError));
  const [pending, startTransition] = useTransition();

  if (!configured) {
    return (
      <div className="grid gap-3">
        <p className="font-medium">{email}</p>
        <p className="text-sm text-text-secondary">
          {t("mailboxes.microsoft.notConfigured")}{" "}
          <Link href="/integrations" className="font-medium text-foreground underline decoration-1 underline-offset-2">
            {t("mailboxes.microsoft.toIntegrations")}
          </Link>
        </p>
        <Button type="button" variant="secondary" className="justify-self-start" onClick={onBack}>
          {t("mailboxes.new.back")}
        </Button>
      </div>
    );
  }

  return (
    <form
      className="grid gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        startTransition(async () => {
          setError(undefined);
          const result = await startMicrosoftSignInAction({ email, displayName: displayName.trim() || undefined, dailyLimit: Number(dailyLimit), minIntervalMinutes: Number(minInterval), mode: "add" });
          if (!result.ok) return setError(errorText(t, result.error));
          window.location.assign(result.url);
        });
      }}
    >
      <div className="grid gap-1">
        <p className="font-medium">{email}</p>
        <p className="text-sm text-text-secondary">{t("mailboxes.microsoft.intro")}</p>
      </div>
      <Field id="ms-display-name" label={t("mailboxes.fields.displayName")} help={t("mailboxes.fields.displayNameHelp")} maxLength={100} value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
      <div className="grid items-start gap-4 sm:grid-cols-2">
        <Field id="ms-daily-limit" type="number" min={1} max={cap} required label={t("mailboxes.fields.dailyLimit")} help={t("mailboxes.fields.dailyLimitHelp", { cap })} value={dailyLimit} onChange={(e) => setDailyLimit(e.target.value)} />
        <Field id="ms-interval" type="number" min={1} max={120} required label={t("mailboxes.fields.minInterval")} value={minInterval} onChange={(e) => setMinInterval(e.target.value)} />
      </div>
      <p className="max-w-[68ch] text-sm text-text-secondary">{t("mailboxes.microsoft.smtpAuthHelp")}</p>
      <FormMessage error={error} />
      <div className="flex flex-wrap gap-3">
        <Button type="submit" pending={pending}>
          <MicrosoftMark />
          {t("mailboxes.microsoft.connect")}
        </Button>
        <Button type="button" variant="secondary" disabled={pending} onClick={onBack}>
          {t("mailboxes.new.back")}
        </Button>
      </div>
    </form>
  );
}

/** A new Microsoft sign-in for a stored mailbox whose sign-in expired or was revoked. */
export function MicrosoftReconnect({ mailboxId, email, result }: { mailboxId: string; email: string; result?: string }) {
  const t = useTranslations();
  const [error, setError] = useState<string | undefined>(result && result !== "ok" ? errorText(t, result) : undefined);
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
              setError(undefined);
              const started = await startMicrosoftSignInAction({ email, dailyLimit: 1, minIntervalMinutes: 1, mode: "reconnect", mailboxId });
              if (!started.ok) return setError(errorText(t, started.error));
              window.location.assign(started.url);
            })
          }
        >
          <MicrosoftMark />
          {t("mailboxes.microsoft.reconnect")}
        </Button>
        <span className="text-xs text-muted-foreground">{t("mailboxes.microsoft.reconnectHelp")}</span>
      </div>
      {result === "ok" && <FormMessage success={t("mailboxes.microsoft.connected")} />}
      <FormMessage error={error} />
    </div>
  );
}

/**
 * Bulk import: signs one row in at Microsoft in a small window, keeping the import page (and its rows) open.
 * The window is opened before the server is asked, so browsers treat it as a direct result of the click.
 */
export function signInInPopup(row: { email: string; displayName?: string; dailyLimit: number; minIntervalMinutes: number }): Promise<string> {
  const popup = window.open("about:blank", `mo-microsoft-${row.email}`, "popup,width=520,height=680");
  if (!popup) return Promise.resolve("popup_blocked");
  return new Promise((resolve) => {
    const done = (status: string) => {
      window.removeEventListener("message", onMessage);
      clearInterval(watch);
      resolve(status);
    };
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; email?: string; status?: string } | null;
      if (event.origin === window.location.origin && data?.type === "mo-microsoft" && data.email === row.email) done(String(data.status));
    };
    window.addEventListener("message", onMessage);
    // A window closed without finishing counts as a cancelled sign-in.
    const watch = setInterval(() => {
      if (popup.closed) done("microsoft_denied");
    }, 1000);
    startMicrosoftSignInAction({ ...row, mode: "popup" }).then(
      (started) => {
        if (!started.ok) {
          popup.close();
          return done(started.error);
        }
        popup.location.href = started.url;
      },
      () => {
        popup.close();
        done("generic");
      },
    );
  });
}
