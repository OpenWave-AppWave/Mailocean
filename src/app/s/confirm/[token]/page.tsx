import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { headers } from "next/headers";
import { withoutQueryValues } from "@/lib/db";
import { describeSignup } from "@/lib/mailing/subscribers";
import { allow, clientIp } from "@/lib/rate-limit";
import { BrandPage, buttonStyle } from "../../brand-page";
import { ConfirmButton } from "./confirm-button";

export const metadata: Metadata = { title: { absolute: "" }, robots: { index: false } };

/** Opening the mailed link changes nothing, so programs that open every link of a mail sign nobody up. */
export default async function ConfirmPage({ params }: PageProps<"/s/confirm/[token]">) {
  const { token } = await params;
  const request = allow(`signup-confirm:${clientIp(await headers())}`, 30, 10 * 60_000) ? await withoutQueryValues(describeSignup(token)) : null;
  if (!request) {
    const t = await getTranslations("signup");
    return (
      <main id="main" className="mx-auto grid min-h-dvh max-w-md content-center gap-3 p-6 text-center">
        <h1 className="text-2xl font-medium text-balance">{t("invalidTitle")}</h1>
        <p className="text-sm text-text-secondary">{t("invalid")}</p>
      </main>
    );
  }
  const t = await getTranslations({ locale: request.look.locale, namespace: "signup" });
  return (
    <BrandPage look={request.look}>
      <h1 className="text-2xl font-bold text-balance">{t("confirmTitle")}</h1>
      <p className="[overflow-wrap:anywhere]">{t("confirm", { list: request.list })}</p>
      <p className="text-sm whitespace-pre-line [overflow-wrap:anywhere]">{request.consentText}</p>
      <ConfirmButton token={token} style={buttonStyle(request.look)} labels={{ button: t("confirmButton"), done: t("done"), failed: t("invalid") }} />
    </BrandPage>
  );
}
