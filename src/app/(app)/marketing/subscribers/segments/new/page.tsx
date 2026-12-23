import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { listsOfBrand } from "@/lib/mailing/newsletters";
import { brandNames } from "@/lib/mailing/brands";
import { SEGMENT_FIELDS, segmentFields } from "@/lib/mailing/segments";
import { requireMember } from "@/lib/session";
import { SegmentForm } from "../segment-form";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("marketing.segments"))("new") };
}

export default async function NewSegmentPage({ searchParams }: PageProps<"/marketing/subscribers/segments/new">) {
  await requireMember();
  const [{ brand }, brands, t] = await Promise.all([searchParams, brandNames(), getTranslations("marketing.segments")]);
  const of = brands.find((b) => b.id === brand);
  if (!of) notFound();
  const [lists, fields] = await Promise.all([listsOfBrand(of.id), segmentFields(of.id)]);
  return (
    <div className="grid max-w-work gap-6">
      <PageHeader title={t("newOf", { brand: of.name })} description={t("help")} />
      <SegmentForm id={null} brandId={of.id} lists={lists.map((list) => ({ value: list.id, label: list.name }))} fields={fields} ownFields={SEGMENT_FIELDS} initial={{ name: "", rules: [{ kind: "clicked", did: true, days: 90 }] }} />
    </div>
  );
}
