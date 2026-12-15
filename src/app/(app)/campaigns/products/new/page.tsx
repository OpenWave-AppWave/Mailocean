import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { requireMember } from "@/lib/session";
import { ProductForm } from "../product-form";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("campaigns.products"))("add") };
}

export default async function NewProductPage() {
  await requireMember();
  const t = await getTranslations("campaigns.products");
  return (
    <section aria-labelledby="product-title" className="glass-dense grid max-w-3xl gap-4 rounded-lg p-5">
      <h2 id="product-title" className="text-base font-semibold">
        {t("add")}
      </h2>
      <ProductForm productId={null} initial={{ name: "", description: "", url: "", benefits: "", leadMagnet: "", proof: "" }} />
    </section>
  );
}
