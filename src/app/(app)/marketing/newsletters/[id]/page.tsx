import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound, redirect } from "next/navigation";
import { MailPreview } from "@/components/mail-editor/mail-preview";
import { PageHeader } from "@/components/page-header";
import { SaveProvider } from "@/components/save-bar";
import { listProducts } from "@/lib/campaigns";
import { getNewsletter, listsOfBrand, newsletterReadiness, newsletterResults } from "@/lib/mailing/newsletters";
import { listSegments } from "@/lib/mailing/segments";
import { CONTACT_VARIABLES, renderBrand } from "@/lib/mailing/templates";
import { mediaOptions } from "@/lib/media";
import { requireMember } from "@/lib/session";
import { shownStatus } from "../status";
import { NewsletterForm } from "./newsletter-form";
import { Results } from "./results";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function generateMetadata({ params }: PageProps<"/marketing/newsletters/[id]">): Promise<Metadata> {
  await requireMember();
  const { id } = await params;
  return { title: UUID.test(id) ? ((await getNewsletter(id))?.name ?? "") : "" };
}

export default async function NewsletterPage({ params }: PageProps<"/marketing/newsletters/[id]">) {
  const { user } = await requireMember();
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const row = await getNewsletter(id);
  const [brand, t] = await Promise.all([row && renderBrand(row.brandId), getTranslations("marketing.newsletters")]);
  if (!row || !brand) notFound();
  if (row.seriesId) redirect(`/marketing/series/${row.seriesId}`);
  const me = user.name.split(" ")[0];
  const content = { subject: row.subject, preheader: row.preheader, doc: row.doc };
  if (row.status !== "draft") {
    const results = await newsletterResults(id);
    return (
      <div className="grid max-w-work gap-8">
        <PageHeader title={row.name} description={t("of", { brand: brand.name })} />
        <Results id={id} name={row.name} status={row.status} shown={shownStatus(row.status, row.startsAt)} startsAt={row.startsAt} finishedAt={row.finishedAt} test={row.subjectB ? { subjects: { a: row.subject, b: row.subjectB }, winner: row.winner, hours: row.testHours ?? 0, share: row.testShare ?? 100 } : null} results={results} />
        <MailPreview content={content} brand={brand} stream="marketing" examples={{ firstName: me }} />
      </div>
    );
  }
  const [lists, segments, readiness, products, { images }] = await Promise.all([listsOfBrand(row.brandId), listSegments(row.brandId), newsletterReadiness(id), listProducts(), mediaOptions()]);
  if (!readiness) notFound();
  return (
    <SaveProvider area="marketing">
      <div className="grid max-w-work gap-6">
        <PageHeader title={row.name} description={t("of", { brand: brand.name })} />
        <NewsletterForm
          id={id}
          brand={brand}
          brandId={row.brandId}
          products={products.map((product) => ({ value: product.id, label: product.name }))}
          sending={{ lists, segments: segments.map((segment) => ({ value: segment.id, label: segment.name })), readiness }}
          images={images.map((image) => ({ id: image.id, name: image.name, alt: image.alt }))}
          variables={[...CONTACT_VARIABLES]}
          me={me}
          initial={{ name: row.name, ...content, listIds: lists.map((list) => list.id).filter((list) => row.listIds.includes(list)), segmentId: row.segmentId ?? "", test: row.subjectB ? { subject: row.subjectB, share: String(row.testShare), hours: String(row.testHours) } : null }}
        />
      </div>
    </SaveProvider>
  );
}
