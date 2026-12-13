import { getTranslations } from "next-intl/server";
import { requireMember } from "@/lib/session";
import { ReportToOpener } from "./report";

// The end of a "Connect with Microsoft" started from a bulk import: tells the import window, then closes.
export default async function MicrosoftDonePage({ searchParams }: PageProps<"/mailboxes/microsoft-done">) {
  const [, t, params] = await Promise.all([requireMember(), getTranslations("mailboxes.microsoft"), searchParams]);
  const status = typeof params.status === "string" && /^[a-z_]{2,40}$/.test(params.status) ? params.status : "generic";
  const email = typeof params.email === "string" ? params.email.slice(0, 254) : "";
  return (
    <section className="glass-panel mx-auto mt-8 grid max-w-md gap-2 rounded-xl p-6 text-center">
      <h1 className="text-base font-semibold">{status === "ok" ? t("connected") : t("notConnected")}</h1>
      <p className="text-sm text-text-secondary">{t("closeWindow")}</p>
      <ReportToOpener status={status} email={email} />
    </section>
  );
}
