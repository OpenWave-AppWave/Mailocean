import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { SaveProvider } from "@/components/save-bar";
import { listProducts } from "@/lib/campaigns";
import { getSeries } from "@/lib/mailing/series";
import { CONTACT_VARIABLES, renderBrand } from "@/lib/mailing/templates";
import { mediaOptions } from "@/lib/media";
import { requireMember } from "@/lib/session";
import { NewsletterForm } from "../../../newsletters/[id]/newsletter-form";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("marketing.series"))("message") };
}

/** The content of one message, in the same editor as a newsletter. */
export default async function SeriesMessagePage({ params }: PageProps<"/marketing/series/[id]/[message]">) {
  const { user } = await requireMember();
  const { id, message: messageId } = await params;
  const row = UUID.test(id) ? await getSeries(id) : null;
  const message = row?.messages.find((one) => one.id === messageId);
  if (!row || !message) notFound();
  // It is being sent as it is: paused first.
  if (row.status === "active") redirect(`/marketing/series/${id}`);
  const [brand, products, { images }, t] = await Promise.all([renderBrand(row.brandId), listProducts(), mediaOptions(), getTranslations("marketing.series")]);
  if (!brand) notFound();
  return (
    <SaveProvider area="marketing">
      <div className="grid max-w-work gap-6">
        <PageHeader
          title={message.name}
          description={t("messageOf", { series: row.name })}
          actions={
            <Link href={`/marketing/series/${id}`} className="text-sm underline underline-offset-2">
              {t("back")}
            </Link>
          }
        />
        <NewsletterForm id={message.id} brandId={row.brandId} products={products.map((product) => ({ value: product.id, label: product.name }))} brand={brand} sending={null} images={images.map((image) => ({ id: image.id, name: image.name, alt: image.alt }))} variables={[...CONTACT_VARIABLES]} me={user.name.split(" ")[0]} initial={{ name: message.name, subject: message.subject, preheader: message.preheader, doc: message.doc, listIds: [], segmentId: "", test: null }} />
      </div>
    </SaveProvider>
  );
}
