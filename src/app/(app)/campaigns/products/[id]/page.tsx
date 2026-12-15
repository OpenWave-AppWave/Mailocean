import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getProduct } from "@/lib/campaigns";
import { requireMember } from "@/lib/session";
import { ProductForm } from "../product-form";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function generateMetadata({ params }: PageProps<"/campaigns/products/[id]">): Promise<Metadata> {
  await requireMember();
  const { id } = await params;
  return { title: UUID.test(id) ? ((await getProduct(id))?.name ?? "") : "" };
}

export default async function ProductPage({ params }: PageProps<"/campaigns/products/[id]">) {
  await requireMember();
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const product = await getProduct(id);
  if (!product) notFound();
  return (
    <section aria-labelledby="product-title" className="glass-dense grid max-w-3xl gap-4 rounded-lg p-5">
      <h2 id="product-title" className="text-base font-semibold">
        {product.name}
      </h2>
      <ProductForm
        productId={product.id}
        initial={{
          name: product.name,
          description: product.description,
          url: product.url ?? "",
          benefits: product.benefits ?? "",
          leadMagnet: product.leadMagnet ?? "",
          proof: product.proof ?? "",
        }}
      />
    </section>
  );
}
