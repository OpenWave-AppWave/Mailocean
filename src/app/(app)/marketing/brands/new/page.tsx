import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/page-header";
import { DEFAULT_LOOK } from "@/lib/mailing/brand-look";
import { mediaOptions } from "@/lib/media";
import { requireMember } from "@/lib/session";
import { BrandForm } from "../brand-form";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("marketing.brands"))("add") };
}

export default async function NewBrandPage() {
  await requireMember();
  const [{ images }, t, locale] = await Promise.all([mediaOptions(), getTranslations("marketing.brands"), getLocale()]);
  return (
    <div className="grid max-w-work gap-6">
      <PageHeader title={t("add")} />
      <BrandForm
        brandId={null}
        logos={images.map(({ id, name, alt }) => ({ id, name, alt }))}
        initial={{ name: "", website: "", logoId: "", look: { ...DEFAULT_LOOK, font: "modern" }, locale: locale === "en" ? "en" : "pl", company: "", address: "", privacyUrl: "", linkDomains: "" }}
      />
    </div>
  );
}
