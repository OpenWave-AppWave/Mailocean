import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { withoutQueryValues } from "@/lib/db";
import { publicList } from "@/lib/mailing/subscribers";
import { BRAND_LINK, BrandPage, BUTTON, buttonStyle } from "../brand-page";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const find = (id: string) => (UUID.test(id) ? withoutQueryValues(publicList(id)) : null);

export async function generateMetadata({ params }: PageProps<"/s/[list]">): Promise<Metadata> {
  const list = await find((await params).list);
  return { title: { absolute: list ? `${list.formTitle ?? list.name} · ${list.look.name}` : "" } };
}

/** The sign-up form of a list. It works without scripts, and says the same whether or not we know the address. */
export default async function SignupPage({ params, searchParams }: PageProps<"/s/[list]">) {
  const [{ list: id }, query] = await Promise.all([params, searchParams]);
  const list = await find(id);
  if (!list) notFound();
  const t = await getTranslations({ locale: list.look.locale, namespace: "signup" });
  const field = "min-h-11 w-full border border-current bg-transparent px-3 text-base outline-offset-2 focus-visible:outline-2";
  const shape = { borderRadius: Math.min(list.look.look.radius, 12) };
  if (query.sent !== undefined)
    return (
      <BrandPage look={list.look}>
        <h1 className="text-2xl font-bold text-balance">{t("sentTitle")}</h1>
        <p>{t("sent")}</p>
      </BrandPage>
    );
  return (
    <BrandPage look={list.look}>
      <h1 className="text-2xl font-bold text-balance [overflow-wrap:anywhere]">{list.formTitle ?? list.name}</h1>
      {list.formText && <p className="whitespace-pre-line [overflow-wrap:anywhere]">{list.formText}</p>}
      <form method="post" action={`/s/${list.id}/join`} className="grid gap-4">
        {query.error !== undefined && (
          <p role="alert" className="font-bold">
            {t(query.error === "consent" ? "needsConsent" : query.error === "busy" ? "busy" : "needsEmail")}
          </p>
        )}
        <label className="grid gap-1.5">
          <span className="font-bold">{t("email")}</span>
          <input type="email" name="email" required maxLength={254} autoComplete="email" className={field} style={shape} />
        </label>
        <label className="grid gap-1.5">
          <span className="font-bold">{t("firstName")}</span>
          <input name="firstName" maxLength={100} autoComplete="given-name" className={field} style={shape} />
        </label>
        {/* For programs that fill in everything they find. */}
        <input type="text" name="nickname" hidden tabIndex={-1} autoComplete="off" aria-hidden="true" />
        <label className="flex items-start gap-3">
          <input type="checkbox" name="consent" value="yes" required className="mt-1 size-5 shrink-0" />
          <span className="whitespace-pre-line [overflow-wrap:anywhere]">{list.consentText}</span>
        </label>
        <button type="submit" className={BUTTON} style={buttonStyle(list.look)}>
          {t("join")}
        </button>
      </form>
      <p className="text-sm">
        {t("anyTime")}{" "}
        {list.privacyUrl && (
          <a href={list.privacyUrl} className={BRAND_LINK}>
            {t("privacy")}
          </a>
        )}
      </p>
    </BrandPage>
  );
}
