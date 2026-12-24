import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { SaveProvider } from "@/components/save-bar";
import { listProducts } from "@/lib/campaigns";
import { CONTACT_VARIABLES, getTemplate, renderBrand } from "@/lib/mailing/templates";
import { mediaOptions } from "@/lib/media";
import { requireMember } from "@/lib/session";
import { TemplateForm } from "./template-form";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function generateMetadata({ params }: PageProps<"/marketing/templates/[id]">): Promise<Metadata> {
  await requireMember();
  const { id } = await params;
  return { title: UUID.test(id) ? ((await getTemplate(id))?.name ?? "") : "" };
}

export default async function TemplatePage({ params }: PageProps<"/marketing/templates/[id]">) {
  const { user } = await requireMember();
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const template = await getTemplate(id);
  const [brand, products, { images }, t] = await Promise.all([template && renderBrand(template.brandId), listProducts(), mediaOptions(), getTranslations("marketing.templates")]);
  if (!template || !brand) notFound();
  return (
    <SaveProvider area="marketing">
      <div className="grid max-w-work gap-6">
        <PageHeader title={template.name} description={t(`about.${template.kind}`, { brand: brand.name })} />
        <TemplateForm
          id={template.id}
          brandId={template.brandId}
          products={products.map((product) => ({ value: product.id, label: product.name }))}
          kind={template.kind}
          brand={brand}
          images={images.map((image) => ({ id: image.id, name: image.name, alt: image.alt }))}
          variables={[...CONTACT_VARIABLES]}
          me={user.name.split(" ")[0]}
          initial={{ name: template.name, key: template.key ?? "", values: template.values, subject: template.subject, preheader: template.preheader, doc: template.doc }}
        />
      </div>
    </SaveProvider>
  );
}
