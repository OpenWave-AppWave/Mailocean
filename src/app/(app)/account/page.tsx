import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { LocaleSwitcher } from "@/components/locale-switcher";
import { PageHeader } from "@/components/page-header";
import { Panel } from "@/components/panel";
import { workingKeys } from "@/lib/connect/keys";
import { workingGrants } from "@/lib/oauth-grants";
import { requireMember } from "@/lib/session";
import { smtpStatus } from "@/lib/system-mail";
import { PasswordForm, ProfileForm } from "./account-forms";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("account"))("title") };
}

export default async function AccountPage() {
  const [{ user }, t] = await Promise.all([requireMember(), getTranslations()]);
  const [keys, assistants, mail] = await Promise.all([workingKeys(user.id), workingGrants(user.id), smtpStatus()]);
  return (
    <div className="grid max-w-work gap-10">
      <PageHeader title={t("account.title")} />
      <Panel aria-labelledby="profile-title" title={<span id="profile-title">{t("account.profile")}</span>}>
        <ProfileForm name={user.name} email={user.email} />
      </Panel>
      <Panel aria-labelledby="password-title" title={<span id="password-title">{t("account.passwordTitle")}</span>}>
        <PasswordForm keys={keys} assistants={assistants} mailWaits={mail !== null && !mail.trusted && mail.updatedById === user.id} />
      </Panel>
      <Panel aria-labelledby="language-title" title={<span id="language-title">{t("language.label")}</span>}>
        {/* Takes effect at once, so there is no save button. */}
        <div className="grid justify-items-start gap-1.5">
          <LocaleSwitcher />
          <p className="text-xs text-muted-foreground">{t("account.languageHelp")}</p>
        </div>
      </Panel>
    </div>
  );
}
