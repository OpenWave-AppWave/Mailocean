import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { listsOfBrand } from "@/lib/mailing/newsletters";
import { getSegment, SEGMENT_FIELDS, segmentFields } from "@/lib/mailing/segments";
import { requireMember } from "@/lib/session";
import { SegmentForm } from "../segment-form";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function generateMetadata({ params }: PageProps<"/marketing/subscribers/segments/[segment]">): Promise<Metadata> {
  await requireMember();
  const { segment } = await params;
  return { title: UUID.test(segment) ? ((await getSegment(segment))?.name ?? "") : "" };
}

export default async function SegmentPage({ params }: PageProps<"/marketing/subscribers/segments/[segment]">) {
  await requireMember();
  const { segment: id } = await params;
  const segment = UUID.test(id) ? await getSegment(id) : null;
  if (!segment) notFound();
  const [lists, fields, t] = await Promise.all([listsOfBrand(segment.brandId), segmentFields(segment.brandId), getTranslations("marketing.segments")]);
  return (
    <div className="grid max-w-work gap-6">
      <PageHeader title={segment.name} description={t("help")} />
      <SegmentForm id={segment.id} brandId={segment.brandId} lists={lists.map((list) => ({ value: list.id, label: list.name }))} fields={fields} ownFields={SEGMENT_FIELDS} initial={{ name: segment.name, rules: segment.rules }} />
    </div>
  );
}
