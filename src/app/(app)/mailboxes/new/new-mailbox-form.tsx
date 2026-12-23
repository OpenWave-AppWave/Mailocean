"use client";

import { runLong } from "@/lib/run-long";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { OwnPasswordField } from "@/components/own-password-field";
import { Button } from "@/components/ui/button";
import type { discoverMailboxAction } from "../actions";
import { errorText } from "../error-text";
import { MicrosoftConnect } from "../microsoft-connect";
import { SettingsFields, type SettingsValues } from "../settings-fields";

type Discovered = Extract<Awaited<ReturnType<typeof discoverMailboxAction>>, { ok: true; microsoft: false }>;
type Microsoft = Extract<Awaited<ReturnType<typeof discoverMailboxAction>>, { ok: true; microsoft: true }>;

/** `microsoft` and `initialEmail` come back from the Microsoft callback when connecting did not work. */
export function NewMailboxForm({ initialEmail = "", microsoftError }: { initialEmail?: string; microsoftError?: string }) {
  const t = useTranslations();
  const router = useRouter();
  const [email, setEmail] = useState(initialEmail);
  const [found, setFound] = useState<Discovered | null>(null);
  const [microsoft, setMicrosoft] = useState<Microsoft | null>(null);
  const [values, setValues] = useState<SettingsValues & { password: string }>();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  // Asked for once the server says that this address was here before.
  const [asks, setAsks] = useState(false);
  const [own, setOwn] = useState("");

  async function discover(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError(null);
    const result = await runLong("discoverMailbox", email);
    setPending(false);
    if (!result.ok) return setError(errorText(t, result.error));
    if (result.microsoft) return setMicrosoft(result);
    setFound(result);
    setAsks(false);
    setValues({
      displayName: "",
      username: result.email,
      password: "",
      smtpHost: result.smtp?.host ?? "",
      smtpPort: String(result.smtp?.port ?? 465),
      imapHost: result.imap?.host ?? "",
      imapPort: String(result.imap?.port ?? 993),
      dailyLimit: "30",
      minIntervalMinutes: "5",
      signature: "",
    });
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!found || !values) return;
    setPending(true);
    setError(null);
    const result = await runLong("createMailbox", { ...values, email: found.email }, asks ? own : "");
    setOwn("");
    if (!result.ok) {
      if (result.error === "known_address") setAsks(true);
      setPending(false);
      return setError(errorText(t, result.error));
    }
    router.push("/mailboxes");
  }

  if (microsoft) {
    return <MicrosoftConnect email={microsoft.email} cap={microsoft.cap} configured={microsoft.configured} onBack={() => setMicrosoft(null)} />;
  }

  if (!found || !values) {
    return (
      <form onSubmit={discover} className="grid gap-4">
        {microsoftError && <FormMessage error={errorText(t, microsoftError)} />}
        <Field id="mailbox-email" type="email" required maxLength={254} label={t("mailboxes.new.emailStep")} help={t("mailboxes.new.emailHelp")} value={email} onChange={(e) => setEmail(e.target.value)} />
        {error && <FormMessage error={error} />}
        <Button pending={pending} type="submit" className="justify-self-start">
          {pending ? t("mailboxes.new.discovering") : t("mailboxes.new.discover")}
        </Button>
      </form>
    );
  }

  const source = { mx: "sourceMx", srv: "sourceSrv", manual: "sourceManual" } as const;
  return (
    <form onSubmit={save} className="grid gap-5">
      <div className="grid gap-1">
        <p className="font-medium">{found.email}</p>
        <p className="text-sm text-text-secondary">{t(`mailboxes.new.${source[found.source]}`)}</p>
        {found.provider !== "generic" && <p className="max-w-[68ch] text-sm text-text-secondary">{t("mailboxes.new.googleHelp")}</p>}
      </div>
      <SettingsFields
        values={values}
        onChange={(name, value) => setValues({ ...values, [name]: value })}
        cap={found.cap}
        passwordLabel={t("mailboxes.fields.password")}
        passwordRequired
      />
      {asks && <OwnPasswordField id="mailbox-own-password" value={own} onChange={setOwn} />}
      {error && <FormMessage error={error} />}
      <div className="flex flex-wrap gap-3">
        <Button pending={pending} type="submit">
          {pending ? t("mailboxes.new.saving") : t("mailboxes.new.save")}
        </Button>
        <Button type="button" variant="secondary" disabled={pending} onClick={() => setFound(null)}>
          {t("mailboxes.new.back")}
        </Button>
      </div>
    </form>
  );
}
